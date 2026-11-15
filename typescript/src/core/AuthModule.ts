import type { UserRequest } from "../types/UserRequest.js";
import { RadiusResponse } from "../types/RadiusResponse.js";

export interface AuthModule {
  name: string;

  /** The module's cache file, if it has one. */
  readonly cachePath?: string;

  authorize(username: UserRequest): Promise<RadiusResponse | null>;

  /** Reloads the module's cached data from ChurchTools (called by the refresh job). */
  refresh?(): Promise<void>;
}
