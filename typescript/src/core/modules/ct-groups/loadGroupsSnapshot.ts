import type pino from "pino";
import type { ChurchToolsClientType } from "../../churchtoolsSetup.js";
import type { SnapshotLoad } from "../../cache/SnapshotCache.js";
import { createCtApi } from "ct-utils";
import { CtStepError, ctStep } from "../../ctStep.js";
import type { CtGroupsConfig } from "./CtGroupsConfigSchema.js";

export interface GroupsEntry {
  id: number;
  groups: number[];
}

export const GUEST_PREFIX_META = "guestPrefix";
/** The config a snapshot was built for; a login with another config reloads it (see `snapshotMatchesConfig`). */
export const CONFIGURED_GROUPS_META = "configuredGroupIds";
export const USERNAME_FIELD_META = "usernameFieldName";

/** All groups ct-groups cares about: access groups plus both VLAN assignment lists, without duplicates. */
export function configuredGroupIds(config: CtGroupsConfig): number[] {
  const ids = new Set<number>(config.wifiAccessGroups ?? []);
  for (const a of config.vlanMapping?.assignments ?? []) ids.add(a.group);
  for (const a of config.vlanMapping?.assignmentsIfRequested ?? []) ids.add(a.group);
  return [...ids];
}

/** True if the snapshot's meta was built for these (sorted) group IDs and this username field. */
export function snapshotMatchesConfig(meta: Record<string, unknown>, groupIds: number[], usernameFieldName: string): boolean {
  const stored = meta[CONFIGURED_GROUPS_META];
  const wanted = sortedIds(groupIds);
  return (
    meta[USERNAME_FIELD_META] === usernameFieldName &&
    Array.isArray(stored) &&
    stored.length === wanted.length &&
    stored.every((id, i) => id === wanted[i])
  );
}

const sortedIds = (ids: number[]): number[] => [...ids].sort((a, b) => a - b);

const normalize = (name: string): string => name.trim().toLowerCase();

/** The step named in this loader's errors. */
const STEP = "ct-groups";
/** The ctradius extension's module, which holds the `settings` category (the guest prefix). */
const CTRADIUS_MODULE_KEY = "ctradius";
const SETTINGS_CATEGORY_NAME = "settings";

/**
 * One configured group's member list. A deleted group counts as empty, so one stale group ID in the config doesn't
 * break every refresh; its members lose access and an error names it. ChurchTools answers the members of a deleted
 * group with 404 for an admin but with 403 `error.forbidden.view` for other users, the same as for a group they can't
 * see (measured 2026-11-22). So a 403 is followed by `GET /groups/{id}`: only its 404 marks the group as deleted. Any
 * other failure (403 of a group that exists or can't be looked up, an answer that isn't a list) fails the refresh.
 */
async function loadMembers(client: ChurchToolsClientType, groupId: number, logger: pino.Logger): Promise<any[]> {
  const path = `/groups/${groupId}/members`;
  let members: unknown;
  try {
    members = await ctStep(STEP, "GET", path, () => client.getAllPages(path));
  } catch (error) {
    const status = error instanceof CtStepError ? error.status : undefined;
    if (status === 404 || (status === 403 && (await groupIsGone(client, groupId)))) {
      logger.error(
        { groupId },
        `Configured group ${groupId} was not found in ChurchTools (${status === 404 ? "404" : "403 on its members, 404 on the group"}); treating it as empty, its members lose access`
      );
      return [];
    }
    throw error;
  }
  if (!Array.isArray(members)) {
    throw new Error(`Unrecognized members answer for group ${groupId}`);
  }
  return members;
}

/** Whether `GET /groups/{id}` answers 404 (the group is deleted or never existed); any other outcome is false. */
async function groupIsGone(client: ChurchToolsClientType, groupId: number): Promise<boolean> {
  const path = `/groups/${groupId}`;
  try {
    await ctStep(STEP, "GET", path, () => client.get(path));
    return false;
  } catch (error) {
    return error instanceof CtStepError && error.status === 404;
  }
}

/** The member's person ID, or undefined when the entry has no usable personId/groupMemberStatus. */
function memberPersonId(member: any): number | undefined {
  const raw = member?.personId;
  const id = typeof raw === "number" ? raw : typeof raw === "string" && /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isInteger(id) || typeof member?.groupMemberStatus !== "string") return undefined;
  return id;
}

/**
 * The ct-radius settings' guest prefix (module `ctradius`, category `settings`, exactly one value). A missing category
 * or a value count other than one (never saved, or a corrupt save) gives no prefix and a warning; anything else that
 * goes wrong (no such module, no right to read the values, an HTTP or network error) fails the refresh.
 */
async function loadGuestPrefix(client: ChurchToolsClientType, logger: pino.Logger): Promise<string> {
  const api = createCtApi(client, CTRADIUS_MODULE_KEY);
  const modulePath = `/custommodules/${CTRADIUS_MODULE_KEY}`;
  const moduleId = await ctStep(STEP, "GET", modulePath, () => api.moduleId(CTRADIUS_MODULE_KEY));
  if (moduleId === null) throw new CtStepError(STEP, "GET", modulePath, "module not found");
  const categoriesPath = `/custommodules/${moduleId}/customdatacategories`;
  const categories = await ctStep(STEP, "GET", categoriesPath, () => api.categories(moduleId));
  const category = categories.find((c) => c.name === SETTINGS_CATEGORY_NAME);
  const values =
    category === undefined
      ? []
      : await ctStep(STEP, "GET", `${categoriesPath}/${category.id}/customdatavalues`, () => api.values(moduleId, category.id));
  const value = values.length === 1 ? values[0]!.value : undefined;
  if (value === undefined) {
    logger.warn("ct-guests settings not found, assuming no guest prefix");
    return "";
  }
  try {
    const prefix = JSON.parse(value)?.usernamePrefix;
    if (typeof prefix === "string") return normalize(prefix);
  } catch {
    // falls through to the warning
  }
  logger.warn("ct-guests settings have no usable usernamePrefix, assuming no guest prefix");
  return "";
}

/**
 * Loads everything ct-groups needs to decide a login in one go. Throws on any failure, so a cache
 * keeps its old snapshot; zero usable persons counts as a failure.
 */
export async function loadGroupsSnapshot(
  client: ChurchToolsClientType,
  usernameFieldName: string,
  groupIds: number[],
  logger: pino.Logger
): Promise<SnapshotLoad<GroupsEntry>> {
  const persons: any[] = await ctStep(STEP, "GET", "/persons", () => client.getAllPages("/persons"));

  const idsByName = new Map<string, Set<number>>();
  for (const p of persons ?? []) {
    const raw = p?.[usernameFieldName];
    if (typeof raw !== "string" || raw.trim() === "") continue;
    const name = normalize(raw);
    if (!Number.isInteger(p.id) || p.id <= 0) {
      logger.warn({ username: name }, "Person without a valid id is ignored");
      continue;
    }
    let ids = idsByName.get(name);
    if (!ids) idsByName.set(name, (ids = new Set()));
    ids.add(p.id);
  }
  if (idsByName.size === 0) {
    throw new Error("ChurchTools returned no persons with a username");
  }

  const entries: Record<string, GroupsEntry> = {};
  const idToName = new Map<number, string>();
  for (const [name, ids] of idsByName) {
    if (ids.size > 1) {
      logger.warn({ username: name }, "Username is held by several persons and is ignored");
      continue;
    }
    const id = [...ids][0]!;
    entries[name] = { id, groups: [] };
    idToName.set(id, name);
  }

  for (const groupId of groupIds) {
    const members = await loadMembers(client, groupId, logger);
    let usable = 0;
    for (const [entryIndex, member] of members.entries()) {
      const personId = memberPersonId(member);
      if (personId === undefined) {
        logger.error({ groupId, entryIndex }, `Member entry ${entryIndex} of group ${groupId} is unrecognized and skipped`);
        continue;
      }
      usable++;
      if (member.groupMemberStatus !== "active") continue;
      const name = idToName.get(personId);
      if (name === undefined) continue;
      const entry = entries[name]!;
      if (!entry.groups.includes(groupId)) entry.groups.push(groupId);
    }
    // Guards against a format change that would silently drop every member of the group.
    if (members.length > 0 && usable === 0) {
      throw new Error(`Unrecognized member entries in group ${groupId}: none of ${members.length} is usable`);
    }
  }
  for (const entry of Object.values(entries)) entry.groups.sort((a, b) => a - b);

  const guestPrefix = await loadGuestPrefix(client, logger);
  return {
    entries,
    meta: {
      [GUEST_PREFIX_META]: guestPrefix,
      [CONFIGURED_GROUPS_META]: sortedIds(groupIds),
      [USERNAME_FIELD_META]: usernameFieldName
    }
  };
}
