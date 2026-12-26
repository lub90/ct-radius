import { Config } from "./Config.js";
import { ChallengeResponse, RejectResponse, RadiusResponse } from "../types/RadiusResponse.js";
import type { AuthModule } from "./AuthModule.js";
import type { AppConfig } from "./AppConfigSchema.js";
import { AuthenticationError } from "../errors/AuthenticationError.js";
import type { UserRequest } from "../types/UserRequest.js";
import { moduleRegistry } from "./ModuleRegistry.js";
import pino from "pino";
import { createChurchToolsClient } from "./churchtoolsSetup.js";
import { startLoginBudget } from "./cache/LoginRefreshLimits.js";
import type { SnapshotStatus } from "./cache/SnapshotCache.js";




/**
 * ChurchTools request timeout of a login process. FreeRADIUS kills a login after 10 s, and a
 * login's refresh has a 6 s deadline (SnapshotCache), so one hanging request must give up first.
 */
export const LOGIN_REQUEST_TIMEOUT_MS = 5000;
/** All snapshot refreshes of one login together (ct-groups and ct-guests) must end within this. */
export const LOGIN_REFRESH_BUDGET_MS = 6000;

export interface CtAuthProviderOptions {
    /** ChurchTools request timeout; default LOGIN_REQUEST_TIMEOUT_MS (the refresh job passes a longer one). */
    requestTimeoutMs?: number;
}

export class CtAuthProvider {

    private readonly modules: AuthModule[];
    private readonly config: AppConfig;
    private readonly logger: pino.Logger;

    constructor(configPath: string, envPath: string | undefined, logger: pino.Logger, options: CtAuthProviderOptions = {}) {
        this.logger = logger;
        this.config = new Config(configPath, envPath).get();
        this.warnUnlistedModuleBlocks(this.config);
        this.modules = this.loadModules(this.config, options.requestTimeoutMs ?? LOGIN_REQUEST_TIMEOUT_MS);
    }

    /** A module block in config.json whose module isn't in `modules` is ignored; say so once (issue #10). */
    private warnUnlistedModuleBlocks(config: AppConfig): void {
        const reserved = new Set(["backendConfig", "allowRequestedVlan", "vlanSeparator", "sessionTimeoutSeconds", "modules"]);
        for (const key of Object.keys(config)) {
            if (reserved.has(key) || config.modules.includes(key)) continue;
            this.logger.warn(`The '${key}' block in config.json is ignored: '${key}' is not listed in modules`);
        }
    }

    private loadModules(config: AppConfig, requestTimeoutMs: number): AuthModule[] {

        // One ChurchTools client shared by all modules
        const churchtoolsClient = createChurchToolsClient(
            config.backendConfig.serverUrl,
            config.backendConfig.apiToken,
            requestTimeoutMs
        );

        return config.modules.map((name) => {
            // Get the module-specific config
            const moduleConfig = config[name] ?? {};

            // The factory method to generate the module
            const factory = moduleRegistry[name];
            if (!factory) {
                throw new Error(`Unknown authorization module '${name}' in config!`);
            }

            // Create the module and return it
            return factory(churchtoolsClient, moduleConfig, this.logger);
        });
    }


    async authorize(username: string): Promise<RadiusResponse> {
        // Get the cleaned up username, if an error occurs it will be caught in the index.ts
        const cleaned: UserRequest = this.cleanUsername(username, this.config);
        startLoginBudget(LOGIN_REFRESH_BUDGET_MS);

        for (const module of this.modules) {
            const result = await module.authorize(cleaned);

            if (result === null || result === undefined) continue;

            if (!(result instanceof RadiusResponse)) {
                throw new Error("Invalid response from authorization module");
            }

            if (result instanceof ChallengeResponse) result.limitSession(this.config.sessionTimeoutSeconds);
            return result.decidedFor(cleaned.username);
        }

        this.logger.info(`User ${username} not known by any module - reject request.`);
        return new RejectResponse().decidedFor(cleaned.username);
    }

    /** The cache file of every module that has one. */
    cachePaths(): { module: string; path: string }[] {
        return this.modules.flatMap((m) => (m.cachePath === undefined ? [] : [{ module: m.name, path: m.cachePath }]));
    }

    /** The stored snapshot of every module that has one, in config order (the health command; no ChurchTools call). */
    async snapshotStatuses(): Promise<{ module: string; status: SnapshotStatus }[]> {
        const statuses: { module: string; status: SnapshotStatus }[] = [];
        for (const module of this.modules) {
            if (!module.snapshotStatus) continue;
            statuses.push({ module: module.name, status: await module.snapshotStatus() });
        }
        return statuses;
    }

    /** Runs checkCredentials() of every module that has one; all failures together in one error. No network call. */
    async checkCredentials(): Promise<void> {
        const failures: string[] = [];
        for (const module of this.modules) {
            if (!module.checkCredentials) continue;
            try {
                await module.checkCredentials();
            } catch (e) {
                failures.push(e instanceof Error ? e.message : String(e));
            }
        }
        if (failures.length > 0) throw new Error(failures.join("; "));
    }

    /** Runs refresh() of every module that has one, one after another; a failing module does not stop the others. */
    async refreshAll(): Promise<{ module: string; ok: boolean; error?: string }[]> {
        const results: { module: string; ok: boolean; error?: string }[] = [];
        for (const module of this.modules) {
            if (!module.refresh) continue;
            try {
                await module.refresh();
                this.logger.info(`Refresh of module ${module.name} succeeded.`);
                results.push({ module: module.name, ok: true });
            } catch (e) {
                const error = e instanceof Error ? e.message : String(e);
                this.logger.error(`Refresh of module ${module.name} failed: ${error}`);
                results.push({ module: module.name, ok: false, error });
            }
        }
        return results;
    }

    private cleanUsername(raw: string, config: AppConfig): UserRequest {
        const trimmed = (raw ?? "").trim();

        if (!trimmed) {
            throw new AuthenticationError("The provided username is empty");
        }

        // If VLAN requests are disabled → simple case
        if (!config.allowRequestedVlan) {
            return {
                username: trimmed.toLowerCase()
            };
        }

        // VLAN requests enabled → split by separator
        const sep = config.vlanSeparator;

        // If separator not present → no VLAN requested
        if (!trimmed.includes(sep)) {
            return {
                username: trimmed.toLowerCase()
            };
        }

        // Seperator is present → separate
        const parts = trimmed.split(sep);
        // Too many separators
        if (parts.length > 2) {
            throw new AuthenticationError(
                `Invalid username format: too many '${sep}' separators. Expected '<username>${sep}<vlanId>'.`
            );
        }
        const [userPart, vlanPart] = parts;
        const username = userPart!.trim();
        const vlanString = vlanPart?.trim();

        if (!username) {
            throw new AuthenticationError(
                `Invalid username format: expected '<username>${sep}<vlanId>', but the username part before '${sep}' is empty.`
            );
        }

        if (!vlanString) {
            throw new AuthenticationError(
                `Invalid username format: expected '<username>${sep}<vlanId>', but no VLAN ID was provided after '${sep}'.`
            );
        }

        // Becomes NaN if vlanString is not a number → the following check will fail
        const vlanId = Number(vlanString);

        if (!Number.isInteger(vlanId) || vlanId < 0) {
            throw new AuthenticationError(
                `Invalid VLAN ID '${vlanString}'. VLAN IDs must be a non-negative integer (0 or higher).`
            );
        }

        return {
            username: username.toLowerCase(),
            requestedVlanId: vlanId,
        };
    }


}

