// Adapted from ct-pass-store extension/src/setup/group-change.ts
/**
 * „Gruppe ändern“ on the access page (spec 8.4, as ct-pass-store 16.5). The rights come from the rights table only:
 * the grant on the new group and the revoke on the old one are built from the same rows (`changesFor`), plus what an
 * earlier version granted (`FORMER_RIGHTS`), so no other right somebody granted by hand is removed (spec 8.6), and no group is
 * ever deleted.
 *
 * Order: grant on the new group (read back: ChurchTools can answer 204 for a grant it ignores) → `access` holds the new group → revoke the table's rows from the old group. An
 * interruption leaves too many rights, never too few; the rights check shows what's left.
 *
 * Resumable: every step decides from ChurchTools and `access` what is still to do. The grant is a `save` (granting
 * again changes nothing), the save is skipped when `access` holds the new group already, and the revoke reads the old
 * roles' rights first and only sends what they still hold, one ID per call (`safeRevoke`, ruling R11). Every run gets
 * the groups the person confirmed (`shown`, both roles, from before the change) and stops when `access` holds others.
 */
import { CtHttpError, type CtApi, type DomainRight, type PermissionChange } from 'ct-utils';
import type { Access } from '@/model/schemas';
import type { RadiusStore } from '@/store/repository';
import { ensureGroup, TEAM_GROUP_TYPE, type GroupChoice } from './provision/groups';
import { withRightsRetry } from './provision/retry';
import { AlreadyChangedError, safeRevoke } from './repair';
import { authIdOf, changesFor, dataIdsOf, FORMER_RIGHTS, type RightIds } from './rights';

export type GroupRole = 'admins' | 'guestManagers';
export type GroupChangeStep = 'prepare' | 'group' | 'grant' | 'save' | 'revoke';

/** ChurchTools' limit for one `POST /permissions/bulk`. */
const MAX_BULK = 100;
const VIEW_GROUP = { module: 'churchgroup', key: 'view group' } as const;

function chunked<T>(list: readonly T[], size = MAX_BULK): T[][] {
    const out: T[][] = [];
    for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
    return out;
}

/** The chosen group can't take the role: it is the role's group already, or the other role's group. */
export class InvalidTargetError extends Error {
    readonly reason: 'same' | 'other';
    constructor(reason: 'same' | 'other') {
        super(reason === 'same' ? 'The new group is the old one' : 'The new group is the other role’s group');
        this.name = 'InvalidTargetError';
        this.reason = reason;
    }
}

/** `access` can't be read as `ok`, or doesn't hold the groups the person confirmed. */
export class AccessChangedError extends Error {
    constructor() {
        super('access is not readable or holds another group meanwhile');
        this.name = 'AccessChangedError';
    }
}

/** A step failed; everything before `step` is written. */
export class GroupChangeError extends Error {
    readonly step: GroupChangeStep;
    readonly cause: unknown;
    /** The group the change started from. */
    readonly oldGroupId: number | undefined;
    /** The new group, once it is known. */
    readonly newGroupId: number | undefined;
    /** A group this run created: re-run with it as the existing group instead of creating a second one. */
    readonly createdGroupId: number | undefined;
    constructor(step: GroupChangeStep, cause: unknown, ids: { oldGroupId?: number; newGroupId?: number; createdGroupId?: number }) {
        super(`The group change stopped at step ${step}`);
        this.name = 'GroupChangeError';
        this.step = step;
        this.cause = cause;
        this.oldGroupId = ids.oldGroupId;
        this.newGroupId = ids.newGroupId;
        this.createdGroupId = ids.createdGroupId;
    }
}

export interface GroupChangeOptions {
    /** Both groups as the confirmation named them, from before the change; the same ones when re-running. */
    shown: Access['groups'];
    /**
     * Members of a new group (the operator for a new admins group). With an existing group they are added too: pass them
     * only for one an earlier try created, which may have stopped before adding them.
     */
    members?: number[];
}

export interface GroupChangeResult {
    /** `access` as stored afterwards. */
    access: Access;
    /** Rights (`"ctradius:key"`) of the table the old group still has through "all categories": reported, never revoked here. */
    keptForAll: string[];
}

const gone = (e: unknown) => e instanceof CtHttpError && e.status === 404;

/** The roles of a group; `[]` for one that is gone. */
async function rolesOf(ct: CtApi, groupId: number): Promise<number[]> {
    try {
        return (await ct.groupRoles(groupId)).map((r) => r.id);
    } catch (e) {
        if (gone(e)) return [];
        throw e;
    }
}

/** The table's rows of `role` on these roles (none for no roles); `managersGroupId` is the one A4 points to. */
function rowsOf(role: GroupRole, roleIds: number[], ids: RightIds, managersGroupId: number): PermissionChange[] {
    if (roleIds.length === 0) return [];
    return changesFor(role, { kind: 'group', roleIds }, { ...ids, managersGroupId });
}

/** What an earlier version granted these roles for `role`, one change per former row. */
function formerRowsOf(role: GroupRole, roleIds: number[], ids: RightIds): PermissionChange[] {
    return FORMER_RIGHTS.filter((r) => r.holder === role).flatMap((row) => {
        const dataId = dataIdsOf(row, ids);
        return roleIds.map((domainId): PermissionChange => ({ domainType: 'group_role', domainId, operation: 'save', authId: authIdOf(row, ids.catalog), ...(dataId ? { dataId } : {}) }));
    });
}

/** A4 alone: the admins' „view group“ on the managers group. */
function a4(adminRoleIds: number[], ids: RightIds, managersGroupId: number): PermissionChange[] {
    const authId = authIdOf(VIEW_GROUP, ids.catalog);
    return rowsOf('admins', adminRoleIds, ids, managersGroupId).filter((c) => c.authId === authId);
}

/** `revoke` without what `keep` still needs on the same role and right (a flag, or single selections). */
function minus(revoke: PermissionChange[], keep: PermissionChange[]): PermissionChange[] {
    return revoke.flatMap((c) => {
        const k = keep.find((x) => x.domainType === c.domainType && x.domainId === c.domainId && x.authId === c.authId);
        if (!k) return [c];
        if (c.dataId === undefined) return [];
        const rest = c.dataId.filter((id) => !(k.dataId ?? []).includes(id));
        return rest.length > 0 ? [{ ...c, dataId: rest }] : [];
    });
}

/**
 * The deletes of `table` that the roles still hold now: a flag the role holds, or the table's IDs among those the
 * role has selected. A right the role doesn't hold (any more) isn't sent, so a re-run sends only what is left.
 */
function stillHeld(table: PermissionChange[], current: ReadonlyMap<number, DomainRight[]>): PermissionChange[] {
    return table.flatMap((c): PermissionChange[] => {
        const held = current.get(c.domainId)?.find((r) => r.authId === c.authId);
        if (!held) return [];
        const base = { domainType: c.domainType, domainId: c.domainId, operation: 'delete' as const, authId: c.authId };
        if (c.dataId === undefined) return [base];
        const selected = held.dataId ?? [];
        const dataId = c.dataId.filter((id) => selected.includes(id));
        return dataId.length > 0 ? [{ ...base, dataId }] : [];
    });
}

/** The module's rights of `table` that the roles hold for all categories (`-1`): taking away single IDs leaves them. */
function heldForAll(table: PermissionChange[], roleIds: number[], current: ReadonlyMap<number, DomainRight[]>, ids: RightIds): string[] {
    const keyOf = new Map([...ids.catalog].map(([key, authId]) => [authId, key]));
    const keys = table
        .filter((c) => c.dataId !== undefined && roleIds.includes(c.domainId))
        .filter((c) => current.get(c.domainId)?.find((r) => r.authId === c.authId)?.dataId?.includes(-1))
        .map((c) => keyOf.get(c.authId) ?? '')
        // "view group" on all groups is a right of ChurchTools, not one of the extension's categories.
        .filter((key) => key.startsWith('ctradius:'));
    return [...new Set(keys)].sort();
}

/** The grant was answered with success, but the roles don't hold it when read back (ChurchTools ignored it). */
export class GrantNotHeldError extends Error {
    readonly missing: PermissionChange[];
    constructor(missing: PermissionChange[]) {
        super(`ChurchTools doesn't show ${missing.length} granted right(s) on the new group's roles`);
        this.name = 'GrantNotHeldError';
        this.missing = missing;
    }
}

/** The grant's changes the roles don't hold now: a flag not held, or a selected ID held neither itself nor through `-1`. */
function notHeld(grant: PermissionChange[], current: ReadonlyMap<number, DomainRight[]>): PermissionChange[] {
    return grant.filter((c) => {
        const held = current.get(c.domainId)?.find((r) => r.authId === c.authId);
        if (!held) return true;
        const selected = held.dataId ?? [];
        return c.dataId !== undefined && !selected.includes(-1) && c.dataId.some((id) => !selected.includes(id));
    });
}

/**
 * Reads the grant back before anything is saved or revoked: ChurchTools can answer success for a grant it ignores.
 * A grant not visible yet (rights cache) is read again after the retry waits; still missing: `GrantNotHeldError`.
 */
async function verifyGrant(ct: CtApi, grant: PermissionChange[]): Promise<void> {
    await withRightsRetry(
        async () => {
            const current = new Map<number, DomainRight[]>();
            for (const id of new Set(grant.map((c) => c.domainId))) current.set(id, await ct.domainPermissions('group_role', id));
            const missing = notHeld(grant, current);
            if (missing.length > 0) throw new GrantNotHeldError(missing);
        },
        undefined,
        (e) => e instanceof GrantNotHeldError,
    );
}

async function apply(ct: CtApi, changes: PermissionChange[]): Promise<void> {
    for (const part of chunked(changes)) await withRightsRetry(() => ct.applyPermissions(part));
}

/**
 * The revoke, one change at a time (ruling R11): a flag is deleted as a whole (it has no selection to lose); a
 * selection loses one ID per call through `safeRevoke`, which reads before and after and grants back anything else
 * that vanished. An ID gone meanwhile is what the revoke wanted anyway.
 */
async function revokeEach(ct: CtApi, changes: PermissionChange[]): Promise<void> {
    for (const c of changes) {
        if (c.dataId === undefined) {
            await withRightsRetry(() => ct.applyPermissions([c]));
            continue;
        }
        for (const id of c.dataId) {
            try {
                await safeRevoke(ct, c, c.authId, id, (call) => withRightsRetry(call));
            } catch (e) {
                if (!(e instanceof AlreadyChangedError)) throw e;
            }
        }
    }
}

/**
 * Moves `role` to the chosen group. Every failure is a `GroupChangeError` naming the step it stopped at; re-running
 * with the same arguments (a created group as `existing`) does the remaining steps. `access` must still hold the
 * groups in `shown`; only the chosen group may be stored already, which is what a run that stopped later leaves.
 */
export async function changeGroup(
    ct: CtApi,
    store: Pick<RadiusStore, 'readAccess' | 'saveAccess'>,
    role: GroupRole,
    choice: GroupChoice,
    ids: RightIds,
    options: GroupChangeOptions,
): Promise<GroupChangeResult> {
    const other: GroupRole = role === 'admins' ? 'guestManagers' : 'admins';
    let step: GroupChangeStep = 'prepare';
    const from = options.shown[role].groupId;
    let newGroupId: number | undefined = choice.kind === 'existing' ? choice.groupId : undefined;
    let createdGroupId: number | undefined;
    try {
        const read = await store.readAccess();
        if (read.state !== 'ok') throw new AccessChangedError();
        const access = read.value;
        const stored = access.groups[role].groupId;
        const otherGroupId = access.groups[other].groupId;
        const chosen = choice.kind === 'existing' ? choice.groupId : undefined;
        if (otherGroupId !== options.shown[other].groupId || (stored !== from && stored !== chosen)) throw new AccessChangedError();
        if (chosen === otherGroupId) throw new InvalidTargetError('other');
        if (chosen === from) throw new InvalidTargetError('same');
        const adminRoleIds = role === 'guestManagers' ? await rolesOf(ct, access.groups.admins.groupId) : [];

        step = 'group';
        const target = await ensureGroup(ct, choice, options.members ?? [], (id) => (createdGroupId = id));
        newGroupId = target.groupId;
        if (choice.kind === 'existing' && options.members?.length) {
            const memberRole = await ct.defaultRole(TEAM_GROUP_TYPE);
            for (const personId of options.members) await ct.addMember(target.groupId, personId, memberRole);
        }

        step = 'grant';
        const managersAfter = role === 'guestManagers' ? target.groupId : otherGroupId;
        const grant = [...rowsOf(role, target.roleIds, ids, managersAfter), ...(role === 'guestManagers' ? a4(adminRoleIds, ids, target.groupId) : [])];
        await apply(ct, grant);
        await verifyGrant(ct, grant);

        step = 'save';
        let saved = access;
        if (stored !== target.groupId) {
            const groups = { ...access.groups, [role]: { groupId: target.groupId } };
            saved = await store.saveAccess({ groups, ...(access.apiUser ? { apiUser: access.apiUser } : {}) }, access.revision);
        }

        step = 'revoke';
        const oldRoleIds = await rolesOf(ct, from);
        const managersBefore = role === 'guestManagers' ? from : otherGroupId;
        let table = [...rowsOf(role, oldRoleIds, ids, managersBefore), ...formerRowsOf(role, oldRoleIds, ids), ...(role === 'guestManagers' ? a4(adminRoleIds, ids, from) : [])];
        // An old group that is also the other role's group keeps what that role needs there.
        if (from === otherGroupId) table = minus(table, rowsOf(other, oldRoleIds, ids, managersAfter));
        const current = new Map<number, DomainRight[]>();
        for (const id of new Set(table.map((c) => c.domainId))) current.set(id, await ct.domainPermissions('group_role', id));
        await revokeEach(ct, stillHeld(table, current));
        return { access: saved, keptForAll: heldForAll(table, oldRoleIds, current, ids) };
    } catch (e) {
        throw new GroupChangeError(step, e, {
            oldGroupId: from,
            ...(newGroupId === undefined ? {} : { newGroupId }),
            ...(createdGroupId === undefined ? {} : { createdGroupId }),
        });
    }
}
