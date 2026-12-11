import type { AuthModule } from "../../AuthModule.js";
import type { UserRequest } from "../../../types/UserRequest.js";
import { ChallengeResponse, RadiusResponse, RejectResponse } from "../../../types/RadiusResponse.js";
import type { CtGuestsConfig } from "./CtGuestsConfigSchema.js";
import { CtGuestsConfigSchema } from "./CtGuestsConfigSchema.js";
import type pino from "pino";
import { SnapshotCache, type SnapshotStatus } from "../../cache/SnapshotCache.js";
import { loadGuestsSnapshot } from "./loadGuestsSnapshot.js";
import type { GuestUser } from "./GuestUser.js";
import { GuestUserSchema } from "./GuestUser.js";
import type { ChurchToolsClientType } from "../../churchtoolsSetup.js";

export class CtGuestsModule implements AuthModule {
  name = "ct-guests";

  private readonly config: CtGuestsConfig;
  private readonly logger: pino.Logger;
  private readonly churchtoolsClient: ChurchToolsClientType;
  private directory: SnapshotCache<GuestUser> | null = null;

  constructor(churchtoolsClient: ChurchToolsClientType, config: unknown, logger: pino.Logger) {
    // Validation
    if (!churchtoolsClient || typeof churchtoolsClient !== "object") {
      throw new Error("Invalid ChurchTools client");
    }

    if (!logger || typeof logger !== "object") {
      throw new Error("Invalid logger");
    }

    this.churchtoolsClient = churchtoolsClient;
    this.logger = logger;
    this.config = this.loadConfig(config);

    if (this.config.cacheTimeout !== undefined) {
      this.logger.warn("ct-guests: 'cacheTimeout' is no longer used and can be removed from the config");
    }
    if (this.config.unknownNameSeconds !== undefined) {
      this.logger.warn("ct-guests: 'unknownNameSeconds' is no longer used and can be removed from the config");
    }
  }

  get cachePath(): string {
    return this.config.cachePath;
  }

  /**
   * Load and validate configuration
   */
  private loadConfig(rawConfig: unknown): CtGuestsConfig {
    // Validate and return the configuration
    const parsed = CtGuestsConfigSchema.safeParse(rawConfig);
    if (!parsed.success) {
      const errors = parsed.error.issues
        .map((e) => `- ${e.path.join(".")}: ${e.message}`)
        .join("\n");
      throw new Error(`Invalid ct-guests configuration:\n${errors}`);
    }
    return parsed.data;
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

  private async getDirectory(): Promise<SnapshotCache<GuestUser>> {
    if (this.directory === null) {
      this.directory = new SnapshotCache<GuestUser>({
        cachePath: this.config.cachePath,
        load: () => loadGuestsSnapshot(this.churchtoolsClient, this.logger, {
          allowedVlans: this.config.allowedVlans,
          vlansRequired: this.config.vlansRequired
        }),
        maxAgeMs: this.config.maxSnapshotAgeSeconds * 1000,
        logger: this.logger
      });
    }
    return this.directory;
  }

  /**
   * Authorize a guest user
   */
  async authorize(req: UserRequest): Promise<RadiusResponse | null> {

    try {
      if (typeof req.username !== "string" || req.username.trim() === "") {
        throw new Error("Invalid username");
      }
      const directory = await this.getDirectory();
      const entry = await directory.lookup(req.username);

      // The snapshot is stored as JSON, so the dates come back as strings: parse again to get Dates.
      let guestUser: GuestUser | undefined;
      if (entry !== undefined) {
        const parsed = GuestUserSchema.safeParse(entry);
        if (!parsed.success) {
          throw new Error(`Guest user validation failed: ${parsed.error.toString()}`);
        }
        guestUser = parsed.data;
      }

      // User not found - forward to next module
      if (guestUser === undefined) {
        this.logger.info(
          `Guest user '${req.username}' not found in ChurchTools guest users - forwarding to next module`
        );
        return null;
      }

      // Check if VLAN is required and assigned
      if (this.config.vlansRequired && guestUser.assignedVlan === undefined) {
        this.logger.info(
          `Guest user '${guestUser.username}' has no VLAN assigned, but VLANs are required - denying access`
        );
        return new RejectResponse();
      }

      // Check that assignedVlan is allowed (an empty allowedVlans list allows no VLAN)
      if (
        guestUser.assignedVlan !== undefined &&
        !this.config.allowedVlans.includes(guestUser.assignedVlan)
      ) {
        this.logger.info(
          `Guest user '${guestUser.username}' is assigned to VLAN ${guestUser.assignedVlan}, which is not in allowedVlans - denying access`
        );
        return new RejectResponse();
      }

      // Check if vlan is requested and the same as returned vlan
      if (req.requestedVlanId !== undefined && (guestUser.assignedVlan !== req.requestedVlanId)) {
        this.logger.info(
          `Guest user '${req.username}' requested a vlan id he is not allowed to use - denying access`
        );
        return new RejectResponse();
      }

      // Check if user's validity period covers today
      if (!this.isWithinValidityPeriod(guestUser.valid.from, guestUser.valid.to)) {
        this.logger.info(
          `Guest user '${req.username}' is outside valid date range - denying access`
        );
        return new RejectResponse();
      }

      // User is valid - return Challenge response with password
      if (guestUser.assignedVlan !== undefined) {
        return new ChallengeResponse(guestUser.password, {
          tunnelType: 13,
          tunnelMediumType: 6,
          tunnelPrivateGroupId: guestUser.assignedVlan,
        });
      } else {
        return new ChallengeResponse(guestUser.password);
      }

    } catch (error) {

      this.logger.error(
        `Error in ct-guests authorization: ${error instanceof Error ? error.message : String(error)
        }`
      );
      throw error;

    }
  }

  /**
   * Check if a date range covers today (to === null means no end)
   */
  private isWithinValidityPeriod(from: Date, to: Date | null): boolean {
    try {
      const now = Date.now();
      return now >= from.getTime() && (to === null || now <= to.getTime());
    } catch (error) {
      throw new Error(
        `Invalid date format in guest user data: ${error instanceof Error ? error.message : String(error)
        }`
      );
    }
  }
}
