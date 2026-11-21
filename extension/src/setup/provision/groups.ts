// Adapted from ct-pass-store extension/src/setup/provision/groups.ts
import { CtForbiddenError, type CtApi } from 'ct-utils';
import { EXTENSION_KEY } from '@/config';
import type { Access } from '@/model/schemas';
import type { RadiusStore } from '@/store/repository';
import { authIdOf, type CategoryName, type RightIds } from '../rights';
import { withRightsRetry } from './retry';

/** New groups are teams (group type 2), active (status 1, set by `createGroup`). */
export const TEAM_GROUP_TYPE = 2;

export type GroupChoice = { kind: 'new'; name: string } | { kind: 'existing'; groupId: number };

/** A group has no role, so no right can be granted to it. */
export class GroupWithoutRolesError extends Error {
    constructor(groupId: number) {
        super(`Group ${groupId} has no role to grant rights to`);
        this.name = 'GroupWithoutRolesError';
    }
}

/**
 * Creates the group or checks the chosen one (spec 8.5, steps 3 and 4) and returns the roles that rights go to.
 * A new group gets each of `members` with the group type's default role: without a role even its members can't read
 * it. An existing group is used as it is (members, status and type unchanged). `onCreated` gets the new group's ID
 * right after it exists, before the members are added, so a failed run can still name it (created-objects list).
 */
export async function ensureGroup(
    ct: CtApi,
    choice: GroupChoice,
    members: number[],
    onCreated?: (groupId: number) => void,
): Promise<{ groupId: number; createdBySetup: boolean; roleIds: number[] }> {
    let groupId: number;
    if (choice.kind === 'existing') {
        groupId = choice.groupId;
    } else {
        const name = choice.name.trim();
        if (name === '') throw new Error('A new group needs a name');
        const role = await ct.defaultRole(TEAM_GROUP_TYPE);
        groupId = await ct.createGroup(name, TEAM_GROUP_TYPE);
        onCreated?.(groupId);
        for (const personId of new Set(members)) await ct.addMember(groupId, personId, role);
    }
    // Rights are cached for a few seconds: a group just created may not be readable yet (403).
    const roleIds = (await withRightsRetry(() => ct.groupRoles(groupId))).map((r) => r.id);
    if (roleIds.length === 0) throw new GroupWithoutRolesError(groupId);
    return { groupId, createdBySetup: choice.kind === 'new', roleIds };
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
        try {
            const g = await ct.group(id);
            out.push({ id, name: g.name, memberCount: g.memberCount });
        } catch (error) {
            if (!(error instanceof CtForbiddenError)) throw error;
            out.push({ id, name: (await ct.groupDetails(id)).name, memberCount: null });
        }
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
