import type { AuthModule } from "../../AuthModule.js";
import type { UserRequest } from "../../../types/UserRequest.js";
import { ChallengeResponse, RadiusResponse, RejectResponse } from "../../../types/RadiusResponse.js";
import type { CtGroupsConfig } from "./CtGroupsConfigSchema.js";
import { CtGroupsConfigSchema } from "./CtGroupsConfigSchema.js";
import type pino from "pino";
import { CtPasswordService } from "./CtPasswordService.js";
import { SnapshotCache, type SnapshotStatus } from "../../cache/SnapshotCache.js";
import { configuredGroupIds, loadGroupsSnapshot, snapshotMatchesConfig } from "./loadGroupsSnapshot.js";
import type { GroupsEntry } from "./loadGroupsSnapshot.js";
import type { UserData } from "./UserData.js";
import type { ChurchToolsClientType } from "../../churchtoolsSetup.js";
import { PassStoreBackendClient } from "./PassStoreBackendClient.js";
import { loadMachineKey } from "./MachineToken.js";
import { field } from "../../field.js";

export class CtGroupsModule implements AuthModule {
  name = "ct-groups";

  private readonly config: CtGroupsConfig;
  private readonly logger: pino.Logger
  private readonly churchtoolsClient: ChurchToolsClientType;
  private passwordService: CtPasswordService | null;
  private directory: SnapshotCache<GroupsEntry> | null;


  constructor(churchtoolsClient: ChurchToolsClientType, config: unknown, logger: pino.Logger) {

    if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0") {
      throw new Error("NODE_TLS_REJECT_UNAUTHORIZED=0 disables certificate checks for the ct-pass-store backend; remove it.");
    }

    if (!churchtoolsClient || typeof churchtoolsClient !== "object") {
      throw new Error("Invalid ChurchTools client");
    }

    if (!logger || typeof logger !== "object") {
      throw new Error("Invalid logger");
    }

    this.churchtoolsClient = churchtoolsClient;
    this.logger = logger;
    this.config = this.loadConfig(config);
    this.passwordService = null;
    this.directory = null;

    if (this.config.cacheTimeout !== undefined) {
      this.logger.warn("ct-groups: 'cacheTimeout' is no longer used and can be removed from the config");
    }
    if (this.config.unknownNameSeconds !== undefined) {
      this.logger.warn("ct-groups: 'unknownNameSeconds' is no longer used and can be removed from the config");
    }
  }

  get cachePath(): string {
    return this.config.pathToCacheFile;
  }

  private loadConfig(rawConfig: unknown): CtGroupsConfig {
    const rawCredentials = field(rawConfig, "credentials");
    if (field(rawCredentials, "privateDecryptionKeyPassword") !== undefined) {
      throw new Error("privateDecryptionKeyPassword must not be defined in the JSON config file. Use environment variables instead.");
    }

    if (field(rawCredentials, "apiToken") !== undefined) {
      throw new Error("apiToken must not be defined in the JSON config file. Use environment variables instead.");
    }

    if (field(rawCredentials, "machineClientKeyPassword") !== undefined) {
      throw new Error("machineClientKeyPassword must not be defined in the JSON config file. Use environment variables instead.");
    }

    // Merge environment variables into the raw config
    const merged = {
      ...(typeof rawConfig === "object" ? rawConfig : {}),

      credentials: {
        ...(typeof rawCredentials === "object" ? rawCredentials : {}),

        // An empty value counts as unset (checked at the first member login)
        privateDecryptionKeyPassword:
          process.env.CT_GROUPS_PRIVATE_DECRYPTION_KEY_PWD || undefined,

        machineClientKeyPassword:
          process.env.CT_GROUPS_MACHINE_CLIENT_KEY_PWD || undefined
      }
    };

    // Validate and return the final config
    const parsed = CtGroupsConfigSchema.safeParse(merged);
    if (!parsed.success) {
      const errors = parsed.error.issues
        .map(e => `- ${e.path.join(".")}: ${e.message}`)
        .join("\n");
      const backendFields = ["backendUrl", "machineClientId", "pathToMachineClientKey"];
      const hint = parsed.error.issues.some(e => backendFields.includes(String(e.path[1])))
        ? "\nSee docs/setup.md (ct-pass-store machine client)."
        : "";
      throw new Error(`Invalid configuration:\n${errors}${hint}`);
    }
    return parsed.data;
  }


  async authorize(req: UserRequest): Promise<RadiusResponse | null> {

    // Resolve user and check if he has wifi access
    if (typeof req.username !== "string" || req.username.trim() === "") {
      throw new Error("Invalid username");
    }
    const directory = await this.getDirectory();
    const entry = await directory.lookup(req.username);
    const userData: UserData | undefined = entry === undefined
      ? undefined
      : { username: req.username.trim().toLowerCase(), id: entry.id, groups: entry.groups };

    if (userData === undefined) {
      this.logger.info(`User '${req.username}' not found in ChurchTools - forwarding to next module`);
      return null;
    }

    if (!this.hasGeneralWifiAccess(userData)) {
      this.logger.info(`User '${req.username}' does not have WiFi access - rejecting request!`);
      return new RejectResponse();
    }


    // Get user's cleartext password
    const passwordService = await this.getPasswordService();
    const pwd = await passwordService.getCleartextPwd(userData.id);

    if (!pwd) {
      this.logger.info(`User '${req.username}' has no password set - denying access!`);
      return new RejectResponse();
    }

    // Determine VLAN assignment
    const vlanId = this.getVlan(userData, req.requestedVlanId);
    if (vlanId !== undefined) {
      // VLAN id assigned - return Challenge response with VLAN attributes
      return new ChallengeResponse(pwd, {
        tunnelType: 13,
        tunnelMediumType: 6,
        tunnelPrivateGroupId: vlanId
      });
    } else if (req.requestedVlanId === undefined) {
      // No VLAN id assigned, but also no VLAN id requested - just return the Challenge response
      return new ChallengeResponse(pwd);
    } else {
      // VLAN id was requested, but no matching VLAN found - Deny access
      this.logger.info(`User '${req.username}' has no allowed VLAN group for requested VLAN ID ${req.requestedVlanId} - denying access!`);
      return new RejectResponse();
    }

  }



  private hasGeneralWifiAccess(user: UserData): boolean {
    let wifiAccessGroups = [...this.config.wifiAccessGroups];

    if (this.config.includeAssignmentGroupsInAccessGroups) {
      const assignments = this.config.vlanMapping?.assignments ?? [];
      const assignmentsIfRequested = this.config.vlanMapping?.assignmentsIfRequested ?? [];

      wifiAccessGroups = [
        ...wifiAccessGroups,
        ...assignments.map(a => a.group),
        ...assignmentsIfRequested.map(a => a.group)
      ];
    }

    return user.groups.some(g => wifiAccessGroups.includes(g));
  }




  private getVlan(user: UserData, requestedVlanId?: number): number | undefined {
    const vlanMapping = this.config.vlanMapping;

    const assignments = vlanMapping?.assignments ?? [];
    const assignmentsIfRequested = vlanMapping?.assignmentsIfRequested ?? [];
    const defaultVlan = vlanMapping?.defaultVlan;

    // ---------------------------------------------------------
    // CASE 1: User requested a specific VLAN
    // ---------------------------------------------------------
    if (requestedVlanId !== undefined) {

      // 1) Check assignmentsIfRequested (in JSON order)
      for (const entry of assignmentsIfRequested) {
        if (
          user.groups.includes(entry.group) &&
          entry.vlan === requestedVlanId
        ) {
          return entry.vlan;
        }
      }

      // 2) Check assignments (in JSON order)
      for (const entry of assignments) {
        if (
          user.groups.includes(entry.group) &&
          entry.vlan === requestedVlanId
        ) {
          return entry.vlan;
        }
      }

      // 3) Check default VLAN
      if (defaultVlan === requestedVlanId) {
        return defaultVlan;
      }

      // 4) Nothing matched
      return undefined;
    }

    // ---------------------------------------------------------
    // CASE 2: No requested VLAN → normal assignment logic
    // ---------------------------------------------------------

    // 1) Check assignments (in JSON order)
    for (const entry of assignments) {
      if (user.groups.includes(entry.group)) {
        return entry.vlan;
      }
    }

    // 2) Check default VLAN
    if (defaultVlan !== undefined) {
      return defaultVlan;
    }

    // 3) No VLAN assigned
    return undefined;
  }



  /** Reloads the snapshot from ChurchTools (used by the refresh job). */
  async refresh(): Promise<void> {
    const directory = await this.getDirectory();
    await directory.refresh();
  }

  /** The state of the stored snapshot (used by the health command). */
  async snapshotStatus(): Promise<SnapshotStatus> {
    return (await this.getDirectory()).status();
  }

  private async getDirectory(): Promise<SnapshotCache<GroupsEntry>> {
    if (this.directory !== null) {
      return this.directory;
    }

    const groupIds = configuredGroupIds(this.config);
    const usernameFieldName = this.config.credentials.usernameFieldName;
    this.directory = new SnapshotCache<GroupsEntry>({
      cachePath: this.config.pathToCacheFile,
      load: () => loadGroupsSnapshot(this.churchtoolsClient, usernameFieldName, groupIds, this.logger),
      maxAgeMs: this.config.maxSnapshotAgeSeconds * 1000,
      logger: this.logger,
      // A snapshot built for other groups or another username field is reloaded at the next login.
      isCurrent: snap => snapshotMatchesConfig(snap.meta, groupIds, usernameFieldName)
    });

    return this.directory;
  }

  private async getPasswordService(): Promise<CtPasswordService> {
    if (this.passwordService !== null) {
      return this.passwordService;
    }

    const credentials = this.config.credentials;
    const decryptionKeyPassword = credentials.privateDecryptionKeyPassword;
    const machineKeyPassword = credentials.machineClientKeyPassword;
    if (decryptionKeyPassword === undefined || machineKeyPassword === undefined) {
      const missing = [
        ...(decryptionKeyPassword === undefined ? ["CT_GROUPS_PRIVATE_DECRYPTION_KEY_PWD"] : []),
        ...(machineKeyPassword === undefined ? ["CT_GROUPS_MACHINE_CLIENT_KEY_PWD"] : []),
      ];
      throw new Error(`ct-groups: ${missing.join(" and ")} must be set for member logins`);
    }

    const backend = new PassStoreBackendClient(
      credentials.backendUrl,
      credentials.machineClientId,
      loadMachineKey(credentials.pathToMachineClientKey, machineKeyPassword),
      this.logger
    );

    this.passwordService = new CtPasswordService(
      backend,
      credentials.pathToPrivateDecryptionKey,
      decryptionKeyPassword,
      this.logger
    );

    return this.passwordService;
  }

}
