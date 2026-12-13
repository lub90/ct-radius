import type { UserRequest } from "../types/UserRequest.js";
import { RadiusResponse } from "../types/RadiusResponse.js";
import type { SnapshotStatus } from "./cache/SnapshotCache.js";

export interface AuthModule {
  name: string;

  /** The module's cache file, if it has one. */
  readonly cachePath?: string;

  authorize(username: UserRequest): Promise<RadiusResponse | null>;

  /** Reloads the module's cached data from ChurchTools (called by the refresh job). */
  refresh?(): Promise<void>;

  /** The state of the module's stored snapshot, for the health command (no ChurchTools call, no refresh). */
  snapshotStatus?(): Promise<SnapshotStatus>;

  /** Loads the module's keys and passphrases without any network call (the start check of ct-radius-server). */
  checkCredentials?(): Promise<void>;
}
