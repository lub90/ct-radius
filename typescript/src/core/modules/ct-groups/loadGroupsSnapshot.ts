import type pino from "pino";
import type { ChurchToolsClientType } from "../../churchtoolsSetup.js";
import type { SnapshotLoad } from "../../cache/SnapshotCache.js";
import { ExtensionData } from "../../../ct-utils/lib/ExtensionData.js";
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

const httpStatus = (error: any): number | undefined => error?.response?.status ?? error?.status;

/**
 * One configured group's member list. A deleted group counts as empty, so one stale group ID in the config doesn't
 * break every refresh; its members lose access and an error names it. ChurchTools answers the members of a deleted
 * group with 404 for an admin but with 403 `error.forbidden.view` for other users, the same as for a group they can't
 * see (measured 2026-11-22). So a 403 is followed by `GET /groups/{id}`: only its 404 marks the group as deleted. Any
 * other failure (403 of a group that exists or can't be looked up, an answer that isn't a list) fails the refresh.
 */
async function loadMembers(client: ChurchToolsClientType, groupId: number, logger: pino.Logger): Promise<any[]> {
  let members: unknown;
  try {
    members = await client.getAllPages(`/groups/${groupId}/members`);
  } catch (error) {
    const status = httpStatus(error);
    if (status === 404 || (status === 403 && (await groupIsGone(client, groupId)))) {
      logger.error(
        { groupId },
        `Configured group ${groupId} was not found in ChurchTools (${status === 404 ? "404" : "403 on its members, 404 on the group"}); treating it as empty, its members lose access`
      );
      return [];
    }
    const reason = status !== undefined ? `HTTP ${status}` : error instanceof Error ? error.message : String(error);
    throw new Error(`Loading the members of group ${groupId} failed: ${reason}`, { cause: error });
  }
  if (!Array.isArray(members)) {
    throw new Error(`Unrecognized members answer for group ${groupId}`);
  }
  return members;
}

/** Whether `GET /groups/{id}` answers 404 (the group is deleted or never existed); any other outcome is false. */
async function groupIsGone(client: ChurchToolsClientType, groupId: number): Promise<boolean> {
  try {
    await client.get(`/groups/${groupId}`);
    return false;
  } catch (error) {
    return httpStatus(error) === 404;
  }
}

/** The member's person ID, or undefined when the entry has no usable personId/groupMemberStatus. */
function memberPersonId(member: any): number | undefined {
  const raw = member?.personId;
  const id = typeof raw === "number" ? raw : typeof raw === "string" && /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isInteger(id) || typeof member?.groupMemberStatus !== "string") return undefined;
  return id;
}

function isNotFound(error: any): boolean {
  return (
    error?.response?.status === 404 ||
    error?.status === 404 ||
    (typeof error?.message === "string" &&
      (/Category ".*" not found\./.test(error.message) ||
        // zero values (never saved) or several (corrupt): ExtensionData's single-entry check
        /^Expected exactly one entry in category/.test(error.message)))
  );
}

async function loadGuestPrefix(client: ChurchToolsClientType, logger: pino.Logger): Promise<string> {
  let value: any;
  try {
    value = await new ExtensionData(client, "ctradius").getCategoryData("settings", true);
  } catch (error) {
    if (isNotFound(error)) {
      logger.warn("ct-guests settings not found, assuming no guest prefix");
      return "";
    }
    throw error;
  }
  try {
    const prefix = JSON.parse(value?.value)?.usernamePrefix;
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
  const persons: any[] = await client.getAllPages("/persons");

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
