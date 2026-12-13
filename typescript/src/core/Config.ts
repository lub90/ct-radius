import fs from "node:fs";
import path from "node:path";
import dotenv from "dotenv";
import { AppConfigSchema, type AppConfig } from "./AppConfigSchema.js";
import { formatConfigIssues } from "./configIssues.js";

export class Config {
    private config: AppConfig;

    constructor(configPath: string, envPath?: string) {
        if (envPath) {
            this.loadEnv(envPath);
        }

        this.config = this.loadConfig(configPath);
    }

    private loadEnv(envPath: string): void {
        // Check if file exists before loading
        if (!fs.existsSync(envPath)) {
            throw new Error(`Env file not found at path: ${envPath}`);
        }

        // Load environment variables
        const result = dotenv.config({ path: envPath, quiet: true });

        // dotenv only throws on file read errors, not syntax errors
        if (result.error) {
            throw new Error(`Failed to load env file '${envPath}': ${result.error.message}`);
        }
    }


    private loadConfig(configPath: string): AppConfig {

        const absolute = path.resolve(configPath);

        // Check if file exists before reading
        if (!fs.existsSync(absolute)) {
            throw new Error(
                `Configuration file not found at '${absolute}'. ` +
                `Please verify the path and ensure the file exists.`
            );
        }

        let raw: string;
        try {
            raw = fs.readFileSync(absolute, "utf-8");
        } catch {
            throw new Error(
                `Failed to read configuration file at '${absolute}'. ` +
                `Ensure the file is readable and permissions are correct.`
            );
        }

        let json: unknown;
        try {
            json = JSON.parse(raw);
        } catch {
            throw new Error(
                `Configuration file at '${absolute}' contains invalid JSON. ` +
                `Please fix the syntax and try again.`
            );
        }

        if (typeof json !== "object" || json === null) {
            throw new Error(`Configuration file at '${absolute}' must contain a JSON object.`);
        }

        if ("backendConfig" in json) {
            throw new Error("backendConfig must not be defined in the JSON config file. Use environment variables instead.");
        }

        // Merge the environment variables into the config
        const merged = {
            ...json,

            // Backend config must be delivered via the environment variables
            backendConfig: {
                serverUrl:
                    process.env.CT_SERVER_URL,

                apiToken:
                    process.env.CT_API_TOKEN
            }
        };

        // Validate global config
        const parsed = AppConfigSchema.safeParse(merged);
        if (!parsed.success) {
            throw new Error(`Invalid configuration:\n${formatConfigIssues(parsed.error.issues)}`);
        }

        // The schema's module blocks are built from the registry at runtime, so zod can't type them; AppConfig keeps
        // the checked fields typed and the module blocks `unknown`.
        return parsed.data as AppConfig;
    }

    get(): AppConfig {
        return this.config;
    }
}
