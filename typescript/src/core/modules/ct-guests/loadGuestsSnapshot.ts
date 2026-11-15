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

/** The username if the record's JSON is readable, else the KV value id. Never the value text (it holds the password). */
function describeEntry(entry: any): string {
  try {
    const username = JSON.parse(entry?.value)?.username;
    if (typeof username === "string") return `username '${username}'`;
  } catch {
    // falls through to the id
  }
  return `id ${entry?.id}`;
}

function parseEntry(entry: any): GuestUser {
  if (!entry || typeof entry !== "object" || !entry.value) {
    throw new Error("Invalid guest user data retrieved - it is not an object!");
  }

  let jsonObject;
  try {
    jsonObject = JSON.parse(entry.value);
  } catch {
    // the parser's message can quote the value, which holds the password
    throw new Error("Failed to parse guest user data: not valid JSON");
  }

  const result = GuestUserSchema.safeParse(jsonObject);
  if (!result.success) {
    const fields = result.error.issues.map((i) => i.path.join(".") || "(record)").join(", ");
    throw new Error(`Guest user validation failed at: ${fields}`);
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
 * Loads all guests of the ctradius extension in one go. Faulty single records are skipped and logged. Throws when
 * the answer isn't a list, when no record of a non-empty list is valid, or on any load failure (also
 * when the extension or the category is missing), so a cache keeps its old snapshot. An empty list is valid.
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
  let valid = 0;
  for (const raw of rawData) {
    let guest: GuestUser;
    try {
      guest = parseEntry(raw);
    } catch (error) {
      logger.error(
        `Guest record ${describeEntry(raw)} is invalid and skipped: ${error instanceof Error ? error.message : String(error)}`
      );
      continue;
    }
    valid++;
    const name = normalize(guest.username);
    const list = byName.get(name);
    if (list) list.push(guest);
    else byName.set(name, [guest]);
  }

  // Guards against a format change that would silently reject every guest. Duplicate usernames count as valid.
  if (rawData.length > 0 && valid === 0) {
    throw new Error(`no valid guest record among ${rawData.length}`);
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
