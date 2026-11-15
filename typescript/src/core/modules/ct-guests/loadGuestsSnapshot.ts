import type pino from "pino";
import type { ChurchToolsClientType } from "../../churchtoolsSetup.js";
import type { SnapshotLoad } from "../../cache/SnapshotCache.js";
import { ExtensionData } from "../../../ct-utils/lib/ExtensionData.js";
import type { GuestUser } from "./GuestUser.js";
import { GuestUserSchema } from "./GuestUser.js";
import { CT_GUESTS } from "./constants.js";

export interface VlanRules {
  allowedVlans: number[];
  vlansRequired: boolean;
}

const normalize = (name: string): string => name.trim().toLowerCase();

function parseEntry(entry: any): GuestUser {
  if (!entry || typeof entry !== "object" || !entry.value) {
    throw new Error("Invalid guest user data retrieved - it is not an object!");
  }

  let jsonObject;
  try {
    jsonObject = JSON.parse(entry.value);
  } catch (error) {
    throw new Error(`Failed to parse guest user data: ${error instanceof Error ? error.message : String(error)}`);
  }

  const result = GuestUserSchema.safeParse(jsonObject);
  if (!result.success) {
    throw new Error(`Guest user validation failed: ${result.error.toString()}`);
  }
  return result.data;
}

/** Warns when the VLAN rules would make authorize reject this guest (never logs the password). */
function warnAboutVlanRules(guest: GuestUser, rules: VlanRules, logger: pino.Logger): void {
  if (guest.assignedVlan === undefined) {
    if (rules.vlansRequired) {
      logger.warn(`Guest '${guest.username}' has no VLAN, but vlansRequired is true: this guest will be denied`);
    }
  } else if (!rules.allowedVlans.includes(guest.assignedVlan)) {
    logger.warn(
      `Guest '${guest.username}' has VLAN ${guest.assignedVlan}, which is not in allowedVlans: this guest will be denied`
    );
  }
}

/**
 * Loads all guests of the ctradius extension in one go. Throws on any failure (also when the
 * extension or the category is missing), so a cache keeps its old snapshot. An empty list is valid.
 */
export async function loadGuestsSnapshot(
  client: ChurchToolsClientType,
  logger: pino.Logger,
  rules: VlanRules
): Promise<SnapshotLoad<GuestUser>> {
  let rawData: any[];
  try {
    // getCategoryData() fails on a missing category itself, so there is no separate hasCategory() call.
    rawData = await new ExtensionData(client, CT_GUESTS.EXTENSION_KEY).getCategoryData(CT_GUESTS.CATEGORY_NAME, false);
  } catch (error) {
    throw new Error(`Failed to load guest data from ChurchTools: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!Array.isArray(rawData)) {
    throw new Error("Guest user data must be an array");
  }

  const byName = new Map<string, GuestUser[]>();
  for (const raw of rawData) {
    const guest = parseEntry(raw);
    const name = normalize(guest.username);
    const list = byName.get(name);
    if (list) list.push(guest);
    else byName.set(name, [guest]);
  }

  const entries: Record<string, GuestUser> = {};
  for (const [name, guests] of byName) {
    if (guests.length > 1) {
      logger.warn({ username: name }, "Guest username is used by several guests and is ignored");
      continue;
    }
    const guest = guests[0]!;
    entries[name] = guest;
    warnAboutVlanRules(guest, rules, logger);
  }
  return { entries };
}
