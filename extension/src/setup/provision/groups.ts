// Adapted from ct-pass-store extension/src/setup/provision/groups.ts
import { ensureGroup as ensureGroupOfType, GroupWithoutRolesError, type CtApi, type GroupChoice } from 'ct-utils';
import { EXTENSION_KEY } from '@/config';
import type { Access } from '@/model/schemas';
import type { RadiusStore } from '@/store/repository';
import { groupInfo } from '../grants';
import { authIdOf, type CategoryName, type RightIds } from '../rights';

/** New groups are teams (group type 2), active (status 1, set by `createGroup`). */
export const TEAM_GROUP_TYPE = 2;

export { GroupWithoutRolesError, type GroupChoice };

/** ct-utils' `ensureGroup` with the type of new groups (spec 8.5, steps 3 and 4). `onCreated`: for the created-objects list. */
export function ensureGroup(ct: CtApi, choice: GroupChoice, members: number[], onCreated?: (groupId: number) => void): ReturnType<typeof ensureGroupOfType> {
    return ensureGroupOfType(ct, choice, { groupTypeId: TEAM_GROUP_TYPE, members, ...(onCreated ? { onCreated } : {}) });
}

/** A group offered as the existing one; `memberCount` is `null` when the operator may not read the group itself. */
export interface GroupOption {
    id: number;
    name: string;
    memberCount: number | null;
}

/** The right that marks a group as already doing a role's job (spec 8.6). */
const MARKER: Record<'admins' | 'guestManagers', { key: string; category: CategoryName }> = {
    admins: { key: 'edit custom data', category: 'settings' },
    guestManagers: { key: 'create custom data', category: 'guests' },
};

/**
 * The groups whose roles already hold `edit custom data` on `settings` (admins) or `create custom data` on `guests`
 * (managers), e.g. granted by hand on an existing installation (spec 8.6), read from the right's holders
 * (`permissionHolders`, needs `administer persons`). Only grants to a group role count; a group without members holds
 * nothing ChurchTools can list here. Names come from `group` (with the member count) or, where the operator may not
 * read the group, from `groupDetails`.
 */
export async function suggestGroups(ct: CtApi, ids: RightIds, role: 'admins' | 'guestManagers'): Promise<GroupOption[]> {
    const { key, category } = MARKER[role];
    const authId = authIdOf({ module: EXTENSION_KEY, key }, ids.catalog);
    const holders = await ct.permissionHolders(authId, ids.categories[category]);
    const groupIds = new Set<number>();
    for (const h of holders) for (const s of h.sources ?? []) if (s.domainType === 'group_role') groupIds.add(s.groupId);
    const out: GroupOption[] = [];
    for (const id of [...groupIds].sort((a, b) => a - b)) {
        out.push(await groupInfo(ct, id));
    }
    return out;
}

export type AccessPatch = { groups?: Access['groups']; apiUser?: Access['apiUser'] };

/**
 * Writes `access` with `patch` over what is stored: an `ok` value is saved with its loaded revision (keeping what the
 * patch doesn't name), a missing or invalid one is created or overwritten in place (revision `null`, ruling R3) and
 * needs `groups`. `newer` and `duplicates` throw in the store before any write.
 */
export async function writeAccess(store: Pick<RadiusStore, 'readAccess' | 'saveAccess'>, patch: AccessPatch): Promise<Access> {
    const read = await store.readAccess();
    if (read.state === 'ok') {
        const { schema: _schema, revision, ...current } = read.value;
        void _schema;
        return store.saveAccess({ ...current, ...patch }, revision);
    }
    if (!patch.groups) throw new Error('access holds no groups yet');
    return store.saveAccess({ groups: patch.groups, ...(patch.apiUser ? { apiUser: patch.apiUser } : {}) }, null);
}
