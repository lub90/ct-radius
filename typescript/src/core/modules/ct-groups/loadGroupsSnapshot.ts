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

/** All groups ct-groups cares about: access groups plus both VLAN assignment lists, without duplicates. */
export function configuredGroupIds(config: CtGroupsConfig): number[] {
  const ids = new Set<number>(config.wifiAccessGroups ?? []);
  for (const a of config.vlanMapping?.assignments ?? []) ids.add(a.group);
  for (const a of config.vlanMapping?.assignmentsIfRequested ?? []) ids.add(a.group);
  return [...ids];
}

const normalize = (name: string): string => name.trim().toLowerCase();

function memberPersonId(member: any, groupId: number): number {
  const raw = member?.personId;
  const id = typeof raw === "number" ? raw : typeof raw === "string" && /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isInteger(id) || typeof member?.groupMemberStatus !== "string") {
    throw new Error(`Unrecognized member entry in group ${groupId}`);
  }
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
    const members: any[] = await client.getAllPages(`/groups/${groupId}/members`);
    for (const member of members ?? []) {
      const personId = memberPersonId(member, groupId);
      if (member.groupMemberStatus !== "active") continue;
      const name = idToName.get(personId);
      if (name === undefined) continue;
      const entry = entries[name]!;
      if (!entry.groups.includes(groupId)) entry.groups.push(groupId);
    }
  }
  for (const entry of Object.values(entries)) entry.groups.sort((a, b) => a - b);

  const guestPrefix = await loadGuestPrefix(client, logger);
  return { entries, meta: { [GUEST_PREFIX_META]: guestPrefix } };
}
