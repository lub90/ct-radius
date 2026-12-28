import type pino from "pino";
import type { ChurchToolsClientType } from "../../churchtoolsSetup.js";
import type { Snapshot, SnapshotLoad } from "../../cache/SnapshotCache.js";
import { createCtApi, type CtValue } from "ct-utils";
import { CtStepError, ctStep } from "../../ctStep.js";
import type { GuestUser } from "./GuestUser.js";
import { GuestUserSchema } from "./GuestUser.js";
import { isAllowedString, MAX_PASSWORD_LENGTH, usernameProblem } from "../../../types/isAllowedString.js";
import { CT_GUESTS } from "./constants.js";
import { field } from "../../field.js";

export interface VlanRules {
  allowedVlans: number[];
  vlansRequired: boolean;
}

const normalize = (name: string): string => name.trim().toLowerCase();

/** The username if the record's JSON is readable, else the KV value id. Never the value text (it holds the password). */
function readableUsername(entry: unknown): string | undefined {
  try {
    const username = field(JSON.parse(String(field(entry, "value"))), "username");
    if (typeof username === "string") return username;
  } catch {
    // not readable
  }
  return undefined;
}

function describeEntry(entry: unknown): string {
  const username = readableUsername(entry);
  return username !== undefined ? `username '${username}'` : `id ${field(entry, "id")}`;
}

function parseEntry(entry: unknown): GuestUser {
  const value = field(entry, "value");
  if (!entry || typeof entry !== "object" || !value) {
    throw new Error("Invalid guest user data retrieved - it is not an object!");
  }

  let jsonObject: unknown;
  try {
    jsonObject = JSON.parse(String(value));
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

const isExpired = (guest: GuestUser): boolean => guest.valid.to !== null && guest.valid.to.getTime() < Date.now();

/** One line naming the guests without a VLAN while VLANs are optional: which network they get is up to the access point. */
function noteGuestsWithoutVlan(guests: GuestUser[], rules: VlanRules, logger: pino.Logger): void {
  if (rules.vlansRequired) return; // warnAboutVlanRules names them
  const names = guests.filter((g) => g.assignedVlan === undefined && !isExpired(g)).map((g) => g.username);
  if (names.length === 0) return;
  logger.info(`${names.length} guest${names.length === 1 ? "" : "s"} without a VLAN (vlansRequired is false): ${names.join(", ")}`);
}

/** Warns when the VLAN rules would make authorize reject this guest (never logs the password). */
function warnAboutVlanRules(guest: GuestUser, rules: VlanRules, logger: pino.Logger): void {
  // an expired guest is rejected anyway, a VLAN warning would only be noise
  if (isExpired(guest)) return;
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

/** Warns when ct-radius refuses the password (login would fail). Never logs the password. */
function warnAboutPassword(guest: GuestUser, logger: pino.Logger): void {
  if (!isAllowedString(guest.password)) {
    logger.warn(`Guest '${guest.username}' has a password with characters ct-radius does not accept: this guest cannot log in`);
  } else if (guest.password.length > MAX_PASSWORD_LENGTH) {
    logger.warn(`Guest '${guest.username}' has a password longer than ${MAX_PASSWORD_LENGTH} characters: this guest cannot log in`);
  }
}

const USERNAME_PROBLEMS = {
  chars: "characters that don't work in a login (space, \", \\ or a control character)",
  separator: "a \"#\", which separates a requested VLAN unless config.json says otherwise (vlanSeparator, allowRequestedVlan)",
  dots: 'two dots in a row or a dot at the end',
  at: 'an "@" that isn\'t followed by a domain'
};

/** Warns when FreeRADIUS rejects the username, or ct-radius gets another one: such a login leaves no line that explains it. */
function warnAboutUsername(guest: GuestUser, logger: pino.Logger): void {
  if (isExpired(guest)) return;
  const problem = usernameProblem(guest.username);
  if (problem === null) return;
  // Only "#" depends on the configuration
  const separator = problem.kind === "chars" && problem.chars.join("") === "#";
  logger.warn(
    `Guest '${guest.username}' has a username with ${USERNAME_PROBLEMS[separator ? "separator" : problem.kind]}: ` +
      (separator ? "this guest probably cannot log in" : "this guest cannot log in")
  );
}

/** The step named in this loader's errors. */
const STEP = "ct-guests";

/**
 * The guest category's values. A missing module or category, a 403 or any other error throws a `CtStepError` naming
 * the step, the method and the path.
 */
async function loadGuestValues(client: ChurchToolsClientType): Promise<CtValue[]> {
  const key = CT_GUESTS.EXTENSION_KEY;
  const api = createCtApi(client, key);
  const modulePath = `/custommodules/${key}`;
  const moduleId = await ctStep(STEP, "GET", modulePath, () => api.moduleId(key));
  if (moduleId === null) throw new CtStepError(STEP, "GET", modulePath, "module not found");
  const categoriesPath = `/custommodules/${moduleId}/customdatacategories`;
  const categories = await ctStep(STEP, "GET", categoriesPath, () => api.categories(moduleId));
  const category = categories.find((c) => c.name === CT_GUESTS.CATEGORY_NAME);
  if (category === undefined) throw new CtStepError(STEP, "GET", categoriesPath, `category "${CT_GUESTS.CATEGORY_NAME}" not found`);
  return ctStep(STEP, "GET", `${categoriesPath}/${category.id}/customdatavalues`, () => api.values(moduleId, category.id));
}

/** The list has records but none is usable. `presentIds`: the value IDs ChurchTools still has. */
export class NoUsableGuestError extends Error {
  constructor(readonly total: number, readonly presentIds: ReadonlySet<number>) {
    super(`no valid guest record among ${total}`);
    this.name = "NoUsableGuestError";
  }
}

/**
 * What stays of the old list after a failed load: when no record was usable, the guests whose record still exists, so
 * that a deleted guest doesn't stay in the list. Undefined (keep all) for any other failure and for a list without IDs.
 */
export function guestsStillPresent(error: unknown, old: Snapshot<GuestUser>): Record<string, GuestUser> | undefined {
  const ids = old.meta.valueIds as Record<string, number> | undefined;
  if (!(error instanceof NoUsableGuestError) || ids === undefined) return undefined;
  return Object.fromEntries(Object.entries(old.entries).filter(([name]) => error.presentIds.has(ids[name]!)));
}

/**
 * Loads all guests of the ctradius extension in one go. Faulty single records are skipped and logged. Throws when
 * no record of a non-empty list is valid, or on any load failure (also when the extension or the category is
 * missing), so a cache keeps its old snapshot. An empty list is valid. `meta.valueIds` has each guest's value ID.
 */
export async function loadGuestsSnapshot(
  client: ChurchToolsClientType,
  logger: pino.Logger,
  rules: VlanRules
): Promise<SnapshotLoad<GuestUser>> {
  const rawData = await loadGuestValues(client);

  const byName = new Map<string, { guest: GuestUser; id: number }[]>();
  const skippedNames = new Set<string>();
  let valid = 0;
  for (const raw of rawData) {
    let guest: GuestUser;
    try {
      guest = parseEntry(raw);
    } catch (error) {
      logger.error(
        `Guest record ${describeEntry(raw)} is invalid and skipped: ${error instanceof Error ? error.message : String(error)}`
      );
      const skippedName = readableUsername(raw);
      if (skippedName !== undefined) skippedNames.add(normalize(skippedName));
      continue;
    }
    valid++;
    const name = normalize(guest.username);
    const list = byName.get(name);
    if (list) list.push({ guest, id: raw.id });
    else byName.set(name, [{ guest, id: raw.id }]);
  }

  // Guards against a format change that would silently reject every guest. Duplicate usernames count as valid.
  if (rawData.length > 0 && valid === 0) {
    throw new NoUsableGuestError(rawData.length, new Set(rawData.map((raw) => raw.id)));
  }

  const entries: Record<string, GuestUser> = {};
  const valueIds: Record<string, number> = {};
  for (const [name, guests] of byName) {
    if (guests.length > 1 || skippedNames.has(name)) {
      logger.warn({ username: name }, "Guest username is used by several guests and is ignored");
      continue;
    }
    const { guest, id } = guests[0]!;
    entries[name] = guest;
    valueIds[name] = id;
    warnAboutVlanRules(guest, rules, logger);
    warnAboutPassword(guest, logger);
    warnAboutUsername(guest, logger);
  }
  noteGuestsWithoutVlan(Object.values(entries), rules, logger);
  return { entries, meta: { valueIds } };
}
