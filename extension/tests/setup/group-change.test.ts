import { describe, expect, it, vi } from 'vitest';
import { CtForbiddenError, MemoryKv, RevokedMoreError, type CtApi, type PermissionChange } from 'ct-utils';
import type { Access } from '@/model/schemas';
import { checkRights, loadRightsInput } from '@/setup/check-rights';
import { AccessChangedError, changeGroup, GroupChangeError, InvalidTargetError } from '@/setup/group-change';
import { changesFor } from '@/setup/rights';
import { ConflictError, RadiusStore } from '@/store/repository';
import { ACCESS, ADMINS, IDS, MANAGERS, OPERATOR, OTHER, auth, granted, instance, notOk } from './rights-fixture';

async function setup() {
    const ct = instance();
    await granted(ct);
    const store = new RadiusStore(new MemoryKv({ settings: [], access: [], guests: [] }));
    await store.saveAccess({ groups: ACCESS.groups, apiUser: ACCESS.apiUser }, null);
    const log: string[] = [];
    const apply = ct.applyPermissions.bind(ct);
    const applySpy = vi.spyOn(ct, 'applyPermissions').mockImplementation(async (changes: PermissionChange[]) => {
        log.push(changes.every((c) => c.operation === 'save') ? 'grant' : changes.every((c) => c.operation === 'delete') ? 'revoke' : 'mixed');
        return apply(changes);
    });
    const save = store.saveAccess.bind(store);
    const saveSpy = vi.spyOn(store, 'saveAccess').mockImplementation(async (v, r) => {
        log.push('save');
        return save(v, r);
    });
    const deleteGroup = vi.spyOn(ct, 'deleteGroup');
    return { ct, store, log, applySpy, saveSpy, deleteGroup, steps: () => log.filter((x, i) => x !== log[i - 1]) };
}
const accessOf = async (store: RadiusStore): Promise<Access> => {
    const r = await store.readAccess();
    if (r.state !== 'ok') throw new Error(r.state);
    return r.value;
};
const checkWith = async (ct: CtApi, access: Access) =>
    notOk(checkRights(await loadRightsInput(ct, { ...IDS, managersGroupId: access.groups.guestManagers.groupId }, access)));

/** Both groups as the confirmation named them. */
const SHOWN = { shown: ACCESS.groups };
const NEW_GROUP = 13;

describe('changeGroup', () => {
    it('admins → existing group: grant, then save, then revoke the old roles; the check is clean afterwards', async () => {
        const { ct, store, steps, applySpy, deleteGroup } = await setup();
        const result = await changeGroup(ct, store, 'admins', { kind: 'existing', groupId: OTHER }, IDS, SHOWN);
        expect(steps()).toEqual(['grant', 'save', 'revoke']);
        // Ruling R11: each revoke call is one change, a flag or exactly one ID.
        const revokes = applySpy.mock.calls.map(([c]) => c).filter((c) => c.some((x) => x.operation === 'delete'));
        expect(revokes.every((c) => c.length === 1 && (c[0]!.dataId === undefined || c[0]!.dataId.length === 1))).toBe(true);
        expect(result.access.groups.admins.groupId).toBe(OTHER);
        expect((await accessOf(store)).groups).toEqual({ admins: { groupId: OTHER }, guestManagers: { groupId: MANAGERS } });
        expect(await ct.domainPermissions('group_role', 100)).toEqual([]);
        expect(await ct.domainPermissions('group_role', 101)).toEqual([]);
        expect(await checkWith(ct, result.access)).toEqual([]);
        expect(deleteGroup).not.toHaveBeenCalled();
    });

    it('managers → existing group: the admins’ "view group" moves with it; old role keeps nothing of the table', async () => {
        const { ct, store, steps } = await setup();
        const result = await changeGroup(ct, store, 'guestManagers', { kind: 'existing', groupId: OTHER }, IDS, SHOWN);
        expect(steps()).toEqual(['grant', 'save', 'revoke']);
        expect(result.access.groups.guestManagers.groupId).toBe(OTHER);
        expect(await ct.domainPermissions('group_role', 110)).toEqual([]);
        const viewGroup = (await ct.domainPermissions('group_role', 100)).find((r) => r.authId === auth('churchgroup:view group'));
        expect(viewGroup?.dataId).toEqual([OTHER]);
        expect(await checkWith(ct, result.access)).toEqual([]);
    });

    it('never touches rights outside the table on the old group', async () => {
        const { ct, store } = await setup();
        const del = auth('ctradius:delete custom data');
        // Admins hold `delete custom data` on guests from the table; on settings it is hand-granted.
        await ct.applyPermissions([{ domainType: 'group_role', domainId: 100, operation: 'save', authId: del, dataId: [1, 3] }]);
        await changeGroup(ct, store, 'admins', { kind: 'existing', groupId: OTHER }, IDS, SHOWN);
        expect(await ct.domainPermissions('group_role', 100)).toEqual([{ authId: del, dataId: [1] }]);
    });

    it('ruling R11: a ChurchTools that drops the whole selection on delete gets the non-table ID back, and the change reports it', async () => {
        const { ct, store, applySpy } = await setup();
        const del = auth('ctradius:delete custom data');
        // Hand-granted on settings (1), besides the table's guests (3).
        await ct.applyPermissions([{ domainType: 'group_role', domainId: 100, operation: 'save', authId: del, dataId: [1, 3] }]);
        const apply = applySpy.getMockImplementation()!;
        applySpy.mockImplementation(async (changes) => apply(changes.map((c) => (c.operation === 'delete' && c.dataId ? { ...c, dataId: [] } : c))));
        const error = (await changeGroup(ct, store, 'admins', { kind: 'existing', groupId: OTHER }, IDS, SHOWN).catch((e: unknown) => e)) as GroupChangeError;
        expect(error).toBeInstanceOf(GroupChangeError);
        expect(error.step).toBe('revoke');
        expect(error.cause).toBeInstanceOf(RevokedMoreError);
        expect((error.cause as RevokedMoreError).restored).toBe(true);
        expect((await ct.domainPermissions('group_role', 100)).find((r) => r.authId === del)?.dataId).toContain(1);
        expect((await accessOf(store)).groups.admins.groupId).toBe(OTHER);
    });

    it('a 403 on the grant is tried again', async () => {
        vi.useFakeTimers();
        try {
            const { ct, store, applySpy } = await setup();
            applySpy.mockRejectedValueOnce(new CtForbiddenError());
            const run = changeGroup(ct, store, 'admins', { kind: 'existing', groupId: OTHER }, IDS, SHOWN).catch((e: unknown) => e);
            await vi.runAllTimersAsync();
            expect(await run).toMatchObject({ access: { groups: { admins: { groupId: OTHER } } } });
        } finally {
            vi.useRealTimers();
        }
    });

    it('a 403 on a revoke retries only the delete: an over-removal answered with 403 is still read back and granted back', async () => {
        vi.useFakeTimers();
        try {
            const { ct, store, applySpy } = await setup();
            const del = auth('ctradius:delete custom data');
            // Hand-granted on settings (1), besides the table's guests (3).
            await ct.applyPermissions([{ domainType: 'group_role', domainId: 100, operation: 'save', authId: del, dataId: [1, 3] }]);
            const apply = applySpy.getMockImplementation()!;
            let once = true;
            applySpy.mockImplementation(async (changes) => {
                const c = changes[0]!;
                if (once && c.operation === 'delete' && c.authId === del) {
                    once = false;
                    // ChurchTools drops the whole selection, then answers 403 (rights cache).
                    await apply([{ ...c, dataId: [1, 3] }]);
                    throw new CtForbiddenError();
                }
                return apply(changes);
            });
            const run = changeGroup(ct, store, 'admins', { kind: 'existing', groupId: OTHER }, IDS, SHOWN).catch((e: unknown) => e);
            await vi.runAllTimersAsync();
            const error = (await run) as GroupChangeError;
            expect(error).toBeInstanceOf(GroupChangeError);
            expect(error.step).toBe('revoke');
            expect(error.cause).toBeInstanceOf(RevokedMoreError);
            expect((error.cause as RevokedMoreError).ids).toEqual([1]);
            // The hand-granted settings ID is back; the revoke stopped at the report (a re-run finishes it).
            expect((await ct.domainPermissions('group_role', 100)).find((r) => r.authId === del)).toEqual({ authId: del, dataId: [1] });
        } finally {
            vi.useRealTimers();
        }
    });

    it('a failure after the save leaves access on the new group and reports the revoke as left; re-running finishes it', async () => {
        const { ct, store, applySpy, saveSpy } = await setup();
        const apply = applySpy.getMockImplementation()!;
        applySpy.mockImplementation(async (changes) => {
            if (changes.some((c) => c.operation === 'delete')) throw new Error('network');
            return apply(changes);
        });
        const error = await changeGroup(ct, store, 'admins', { kind: 'existing', groupId: OTHER }, IDS, SHOWN).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(GroupChangeError);
        expect((error as GroupChangeError).step).toBe('revoke');
        expect((error as GroupChangeError).oldGroupId).toBe(ADMINS);
        expect((error as GroupChangeError).newGroupId).toBe(OTHER);
        expect((await accessOf(store)).groups.admins.groupId).toBe(OTHER);
        expect((await ct.domainPermissions('group_role', 100)).length).toBeGreaterThan(0);

        applySpy.mockImplementation(apply);
        saveSpy.mockClear();
        const result = await changeGroup(ct, store, 'admins', { kind: 'existing', groupId: OTHER }, IDS, SHOWN);
        expect(saveSpy).not.toHaveBeenCalled();
        expect(await ct.domainPermissions('group_role', 100)).toEqual([]);
        expect(await checkWith(ct, result.access)).toEqual([]);
    });

    it('a failed grant writes no access and revokes nothing; re-running does it all', async () => {
        const { ct, store, applySpy, log } = await setup();
        const apply = applySpy.getMockImplementation()!;
        applySpy.mockImplementationOnce(async () => {
            log.push('grant-failed');
            throw new Error('network');
        });
        const error = await changeGroup(ct, store, 'admins', { kind: 'existing', groupId: OTHER }, IDS, SHOWN).catch((e: unknown) => e);
        expect((error as GroupChangeError).step).toBe('grant');
        expect(log).toEqual(['grant-failed']);
        expect((await accessOf(store)).groups.admins.groupId).toBe(ADMINS);
        applySpy.mockImplementation(apply);
        await changeGroup(ct, store, 'admins', { kind: 'existing', groupId: OTHER }, IDS, SHOWN);
        expect((await accessOf(store)).groups.admins.groupId).toBe(OTHER);
    });

    it('a grant ChurchTools ignores (204, nothing held) stops at grant: no access saved, nothing revoked', async () => {
        vi.useFakeTimers();
        try {
            const { ct, store, applySpy, saveSpy, log } = await setup();
            const apply = applySpy.getMockImplementation()!;
            applySpy.mockImplementation(async (changes) => {
                if (changes.every((c) => c.operation === 'save')) {
                    log.push('grant-ignored');
                    return;
                }
                return apply(changes);
            });
            const before = await ct.domainPermissions('group_role', 100);
            const run = changeGroup(ct, store, 'admins', { kind: 'existing', groupId: OTHER }, IDS, SHOWN).catch((e: unknown) => e);
            await vi.runAllTimersAsync();
            const error = (await run) as GroupChangeError;
            expect(error).toBeInstanceOf(GroupChangeError);
            expect(error.step).toBe('grant');
            expect(error.newGroupId).toBe(OTHER);
            expect(saveSpy).not.toHaveBeenCalled();
            expect(log).not.toContain('revoke');
            expect((await accessOf(store)).groups.admins.groupId).toBe(ADMINS);
            expect(await ct.domainPermissions('group_role', 100)).toEqual(before);
        } finally {
            vi.useRealTimers();
        }
    });

    it('a grant that shows up only on a later read (rights cache) is waited for, then the change goes on', async () => {
        vi.useFakeTimers();
        try {
            const { ct, store, steps } = await setup();
            const read = ct.domainPermissions.bind(ct);
            let late = 2;
            vi.spyOn(ct, 'domainPermissions').mockImplementation(async (type, id) => (type === 'group_role' && id === 120 && late-- > 0 ? [] : read(type, id)));
            const run = changeGroup(ct, store, 'admins', { kind: 'existing', groupId: OTHER }, IDS, SHOWN);
            await vi.runAllTimersAsync();
            const result = await run;
            expect(steps()).toEqual(['grant', 'save', 'revoke']);
            expect(result.access.groups.admins.groupId).toBe(OTHER);
        } finally {
            vi.useRealTimers();
        }
    });

    it('a new admins group gets the members given; a failure after creating it names the group for the next try', async () => {
        const { ct, store, applySpy } = await setup();
        const apply = applySpy.getMockImplementation()!;
        applySpy.mockImplementationOnce(async () => {
            throw new Error('network');
        });
        const error = (await changeGroup(ct, store, 'admins', { kind: 'new', name: 'WLAN-Admins neu' }, IDS, { ...SHOWN, members: [OPERATOR] }).catch((e: unknown) => e)) as GroupChangeError;
        expect(error.step).toBe('grant');
        const created = error.createdGroupId!;
        expect(created).toBeGreaterThan(0);
        expect((await ct.groupMembers(created)).map((m) => m.id)).toEqual([OPERATOR]);
        applySpy.mockImplementation(apply);
        const result = await changeGroup(ct, store, 'admins', { kind: 'existing', groupId: created }, IDS, SHOWN);
        expect(result.access.groups.admins.groupId).toBe(created);
        expect(await checkWith(ct, result.access)).toEqual([]);
    });

    it.each(['admins', 'guestManagers'] as const)('one group with both roles, %s moves: the group keeps exactly what its other role needs', async (role) => {
        const ct = instance();
        const store = new RadiusStore(new MemoryKv({ settings: [], access: [], guests: [] }));
        const groups = { admins: { groupId: ADMINS }, guestManagers: { groupId: ADMINS } };
        const before = await store.saveAccess({ groups }, null);
        const ids = { ...IDS, managersGroupId: ADMINS };
        for (const holder of ['admins', 'guestManagers'] as const) await ct.applyPermissions(changesFor(holder, { kind: 'group', roleIds: [100, 101] }, ids));
        expect((await checkWith(ct, before)).filter((f) => f.holder !== 'apiUser')).toEqual([]);

        const result = await changeGroup(ct, store, role, { kind: 'existing', groupId: OTHER }, ids, { shown: groups });
        expect(result.access.groups).toEqual({ ...groups, [role]: { groupId: OTHER } });
        // Read directly, not through the rights check: what the remaining role needs, and nothing else.
        const other = role === 'admins' ? 'guestManagers' : 'admins';
        const needed = changesFor(other, { kind: 'group', roleIds: [100] }, { ...IDS, managersGroupId: role === 'admins' ? ADMINS : OTHER });
        const sorted = (rights: { authId: number; dataId?: number[] | null }[]) =>
            rights.map((r) => `${r.authId}:${[...(r.dataId ?? [])].sort().join()}`).sort();
        for (const roleId of [100, 101]) expect(sorted(await ct.domainPermissions('group_role', roleId))).toEqual(sorted(needed));
    });

    it('refuses the same group and the other role’s group before writing anything', async () => {
        const { ct, store, log } = await setup();
        for (const [role, groupId, reason] of [
            ['admins', ADMINS, 'same'],
            ['admins', MANAGERS, 'other'],
            ['guestManagers', ADMINS, 'other'],
        ] as const) {
            const error = (await changeGroup(ct, store, role, { kind: 'existing', groupId }, IDS, SHOWN).catch((e: unknown) => e)) as GroupChangeError;
            expect(error.step).toBe('prepare');
            expect(error.cause).toBeInstanceOf(InvalidTargetError);
            expect((error.cause as InvalidTargetError).reason).toBe(reason);
        }
        expect(log).toEqual([]);
    });

    it.each([['a network failure', () => new Error('network')], ['a conflict', () => new ConflictError('changed')]])('%s at the save: step save, nothing revoked; re-running finishes it', async (_, make) => {
        const { ct, store, log, saveSpy } = await setup();
        const cause = make();
        saveSpy.mockRejectedValueOnce(cause);
        const error = (await changeGroup(ct, store, 'admins', { kind: 'existing', groupId: OTHER }, IDS, SHOWN).catch((e: unknown) => e)) as GroupChangeError;
        expect(error).toMatchObject({ step: 'save', cause, oldGroupId: ADMINS, newGroupId: OTHER });
        expect(log).not.toContain('revoke');
        const result = await changeGroup(ct, store, 'admins', { kind: 'existing', groupId: OTHER }, IDS, SHOWN);
        expect(await ct.domainPermissions('group_role', 100)).toEqual([]);
        expect(await checkWith(ct, result.access)).toEqual([]);
    });

    it.each([
        ['the API user', { groups: ACCESS.groups, apiUser: { personId: 4 } }],
        ['the role’s group', { groups: { ...ACCESS.groups, admins: { groupId: NEW_GROUP } }, apiUser: ACCESS.apiUser }],
    ])('%s changed during the grant: the save refuses, the other person’s value stays and nothing is revoked', async (_, value) => {
        const { ct, store, applySpy, saveSpy, log } = await setup();
        const apply = applySpy.getMockImplementation()!;
        applySpy.mockImplementationOnce(async (changes) => {
            await apply(changes);
            await store.saveAccess(value, 1);
        });
        const error = (await changeGroup(ct, store, 'admins', { kind: 'existing', groupId: OTHER }, IDS, SHOWN).catch((e: unknown) => e)) as GroupChangeError;
        expect(error.step).toBe('save');
        expect(error.cause).toBeInstanceOf(ConflictError);
        expect(saveSpy).toHaveBeenCalledTimes(2); // the other person's, then the refused one
        expect(await accessOf(store)).toMatchObject({ ...value, revision: 2 });
        expect(log).not.toContain('revoke');
    });

    it('takes from the old admins group what version 1.0.x granted it on access', async () => {
        const { ct, store } = await setup();
        const edit = auth('ctradius:edit custom data');
        for (const domainId of [100, 101]) await ct.applyPermissions([{ domainType: 'group_role', domainId, operation: 'save', authId: edit, dataId: [2] }]);
        await changeGroup(ct, store, 'admins', { kind: 'existing', groupId: OTHER }, IDS, SHOWN);
        expect(await ct.domainPermissions('group_role', 100)).toEqual([]);
        expect(await ct.domainPermissions('group_role', 101)).toEqual([]);
        // The new group never gets it.
        expect((await ct.domainPermissions('group_role', 120)).find((r) => r.authId === edit)?.dataId).not.toContain(2);
    });

    it('moving the managers leaves a right on access that somebody granted them by hand', async () => {
        const { ct, store } = await setup();
        const edit = auth('ctradius:edit custom data');
        await ct.applyPermissions([{ domainType: 'group_role', domainId: 110, operation: 'save', authId: edit, dataId: [2] }]);
        await changeGroup(ct, store, 'guestManagers', { kind: 'existing', groupId: OTHER }, IDS, SHOWN);
        expect(await ct.domainPermissions('group_role', 110)).toEqual([{ authId: edit, dataId: [2] }]);
    });

    it('a new group whose member couldn’t be added gets it on the next try; an existing one keeps its members', async () => {
        const { ct, store } = await setup();
        vi.spyOn(ct, 'addMember').mockRejectedValueOnce(new Error('network'));
        const error = (await changeGroup(ct, store, 'admins', { kind: 'new', name: 'Neu' }, IDS, { ...SHOWN, members: [OPERATOR] }).catch((e: unknown) => e)) as GroupChangeError;
        expect(error.step).toBe('group');
        const groupId = error.createdGroupId!;
        expect(ct.memberRoles(groupId)).toEqual([]);
        await changeGroup(ct, store, 'admins', { kind: 'existing', groupId }, IDS, { ...SHOWN, members: [OPERATOR] });
        expect(ct.memberRoles(groupId).map((m) => m.personId)).toEqual([OPERATOR]);
        const add = vi.spyOn(ct, 'addMember').mockClear();
        await changeGroup(ct, store, 'guestManagers', { kind: 'existing', groupId: OTHER }, IDS, { shown: { admins: { groupId }, guestManagers: { groupId: MANAGERS } } });
        expect(add).not.toHaveBeenCalled();
    });

    it('stops when access can’t be read as a valid value', async () => {
        const { ct, store, log } = await setup();
        vi.spyOn(store, 'readAccess').mockResolvedValue({ state: 'missing' });
        const error = (await changeGroup(ct, store, 'admins', { kind: 'existing', groupId: OTHER }, IDS, SHOWN).catch((e: unknown) => e)) as GroupChangeError;
        expect(error).toMatchObject({ step: 'prepare', cause: { name: 'AccessChangedError' } });
        expect(log.filter((x) => x !== 'save')).toEqual([]);
    });

    describe('access changed between the confirmation and the run', () => {
        const swap = (store: RadiusStore, groups: Access['groups']) => store.saveAccess({ groups, apiUser: ACCESS.apiUser }, 1);

        it.each([
            ['the role’s group, existing target', 'admins', { admins: { groupId: NEW_GROUP }, guestManagers: { groupId: MANAGERS } }, { kind: 'existing', groupId: OTHER }],
            ['the role’s group, new target', 'admins', { admins: { groupId: NEW_GROUP }, guestManagers: { groupId: MANAGERS } }, { kind: 'new', name: 'Neu' }],
            ['the other role’s group, moving the admins', 'admins', { admins: { groupId: ADMINS }, guestManagers: { groupId: NEW_GROUP } }, { kind: 'existing', groupId: OTHER }],
            ['the other role’s group, moving the managers', 'guestManagers', { admins: { groupId: NEW_GROUP }, guestManagers: { groupId: MANAGERS } }, { kind: 'existing', groupId: OTHER }],
            ['the other role’s group, new target', 'guestManagers', { admins: { groupId: NEW_GROUP }, guestManagers: { groupId: MANAGERS } }, { kind: 'new', name: 'Neu' }],
            ['the other role’s group is the target now', 'admins', { admins: { groupId: ADMINS }, guestManagers: { groupId: OTHER } }, { kind: 'existing', groupId: OTHER }],
        ] as const)('%s: stops before anything is written', async (_, role, groups, choice) => {
            const { ct, store, log } = await setup();
            await swap(store, groups);
            log.length = 0;
            const create = vi.spyOn(ct, 'createGroup');
            const error = (await changeGroup(ct, store, role, choice, IDS, SHOWN).catch((e: unknown) => e)) as GroupChangeError;
            expect(error.step).toBe('prepare');
            expect(error.cause).toBeInstanceOf(AccessChangedError);
            expect(log).toEqual([]);
            expect(create).not.toHaveBeenCalled();
            expect((await accessOf(store)).groups).toEqual(groups);
        });

        it('the other role’s group changed before a run is continued: stops, nothing more is revoked', async () => {
            const { ct, store, log } = await setup();
            await swap(store, { admins: { groupId: OTHER }, guestManagers: { groupId: NEW_GROUP } });
            log.length = 0;
            const error = (await changeGroup(ct, store, 'admins', { kind: 'existing', groupId: OTHER }, IDS, SHOWN).catch((e: unknown) => e)) as GroupChangeError;
            expect(error.cause).toBeInstanceOf(AccessChangedError);
            expect(log).toEqual([]);
        });

        it('only the API user changed: the change runs and keeps the new API user', async () => {
            const { ct, store } = await setup();
            await store.saveAccess({ groups: ACCESS.groups, apiUser: { personId: 4 } }, 1);
            const result = await changeGroup(ct, store, 'admins', { kind: 'existing', groupId: OTHER }, IDS, SHOWN);
            expect(result.access).toMatchObject({ groups: { admins: { groupId: OTHER } }, apiUser: { personId: 4 } });
        });
    });

    describe('rights held through "all categories" (-1)', () => {
        it('on the old group: the table’s own IDs go, the rest stays and is reported', async () => {
            const { ct, store } = await setup();
            const [del, edit] = [auth('ctradius:delete custom data'), auth('ctradius:edit custom data')];
            await ct.applyPermissions([
                { domainType: 'group_role', domainId: 100, operation: 'save', authId: del, dataId: [-1, 3] },
                { domainType: 'group_role', domainId: 101, operation: 'save', authId: del, dataId: [-1] },
                { domainType: 'group_role', domainId: 101, operation: 'save', authId: edit, dataId: [-1] },
            ]);
            const result = await changeGroup(ct, store, 'admins', { kind: 'existing', groupId: OTHER }, IDS, SHOWN);
            expect(result.keptForAll).toEqual(['ctradius:delete custom data', 'ctradius:edit custom data']);
            expect(await ct.domainPermissions('group_role', 100)).toEqual([{ authId: del, dataId: [-1] }]);
        });

        it('is reported for the old managers group too', async () => {
            const { ct, store } = await setup();
            await ct.applyPermissions([{ domainType: 'group_role', domainId: 110, operation: 'save', authId: auth('ctradius:view custom data'), dataId: [-1] }]);
            expect((await changeGroup(ct, store, 'guestManagers', { kind: 'existing', groupId: OTHER }, IDS, SHOWN)).keptForAll).toEqual(['ctradius:view custom data']);
        });

        it('reports nothing when the old group holds none, nor a "view group" on all groups', async () => {
            const { ct, store } = await setup();
            await ct.applyPermissions([{ domainType: 'group_role', domainId: 100, operation: 'save', authId: auth('churchgroup:view group'), dataId: [-1] }]);
            expect((await changeGroup(ct, store, 'admins', { kind: 'existing', groupId: OTHER }, IDS, SHOWN)).keptForAll).toEqual([]);
        });

        it('on the new group: a grant ChurchTools shows only as -1 counts as held', async () => {
            const { ct, store } = await setup();
            const edit = auth('ctradius:edit custom data');
            const read = ct.domainPermissions.bind(ct);
            vi.spyOn(ct, 'domainPermissions').mockImplementation(async (type, id) =>
                (await read(type, id)).map((r) => (type === 'group_role' && id === 120 && r.authId === edit ? { ...r, dataId: [-1] } : r)),
            );
            expect((await changeGroup(ct, store, 'admins', { kind: 'existing', groupId: OTHER }, IDS, SHOWN)).access.groups.admins.groupId).toBe(OTHER);
        });
    });
});
