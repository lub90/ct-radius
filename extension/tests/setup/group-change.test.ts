import { describe, expect, it, vi } from 'vitest';
import { CtForbiddenError, MemoryKv, type CtApi, type PermissionChange } from 'ct-utils';
import type { Access } from '@/model/schemas';
import { checkRights, loadRightsInput } from '@/setup/check-rights';
import { changeGroup, GroupChangeError, InvalidTargetError } from '@/setup/group-change';
import { RevokedMoreError } from '@/setup/repair';
import { RadiusStore } from '@/store/repository';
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

describe('changeGroup', () => {
    it('admins → existing group: grant, then save, then revoke the old roles; the check is clean afterwards', async () => {
        const { ct, store, steps, applySpy, deleteGroup } = await setup();
        const result = await changeGroup(ct, store, 'admins', { kind: 'existing', groupId: OTHER }, IDS);
        expect(steps()).toEqual(['grant', 'save', 'revoke']);
        // Ruling R11: each revoke call is one change, a flag or exactly one ID.
        const revokes = applySpy.mock.calls.map(([c]) => c).filter((c) => c.some((x) => x.operation === 'delete'));
        expect(revokes.every((c) => c.length === 1 && (c[0]!.dataId === undefined || c[0]!.dataId.length === 1))).toBe(true);
        expect(result.groups.admins.groupId).toBe(OTHER);
        expect((await accessOf(store)).groups).toEqual({ admins: { groupId: OTHER }, guestManagers: { groupId: MANAGERS } });
        expect(await ct.domainPermissions('group_role', 100)).toEqual([]);
        expect(await ct.domainPermissions('group_role', 101)).toEqual([]);
        expect(await checkWith(ct, result)).toEqual([]);
        expect(deleteGroup).not.toHaveBeenCalled();
    });

    it('managers → existing group: the admins’ "view group" moves with it; old role keeps nothing of the table', async () => {
        const { ct, store, steps } = await setup();
        const result = await changeGroup(ct, store, 'guestManagers', { kind: 'existing', groupId: OTHER }, IDS);
        expect(steps()).toEqual(['grant', 'save', 'revoke']);
        expect(result.groups.guestManagers.groupId).toBe(OTHER);
        expect(await ct.domainPermissions('group_role', 110)).toEqual([]);
        const viewGroup = (await ct.domainPermissions('group_role', 100)).find((r) => r.authId === auth('churchgroup:view group'));
        expect(viewGroup?.dataId).toEqual([OTHER]);
        expect(await checkWith(ct, result)).toEqual([]);
    });

    it('never touches rights outside the table on the old group', async () => {
        const { ct, store } = await setup();
        const del = auth('ctradius:delete custom data');
        // Admins hold `delete custom data` on guests from the table; on settings it is hand-granted.
        await ct.applyPermissions([{ domainType: 'group_role', domainId: 100, operation: 'save', authId: del, dataId: [1, 3] }]);
        await changeGroup(ct, store, 'admins', { kind: 'existing', groupId: OTHER }, IDS);
        expect(await ct.domainPermissions('group_role', 100)).toEqual([{ authId: del, dataId: [1] }]);
    });

    it('ruling R11: a ChurchTools that drops the whole selection on delete gets the non-table ID back, and the change reports it', async () => {
        const { ct, store, applySpy } = await setup();
        const del = auth('ctradius:delete custom data');
        // Hand-granted on settings (1), besides the table's guests (3).
        await ct.applyPermissions([{ domainType: 'group_role', domainId: 100, operation: 'save', authId: del, dataId: [1, 3] }]);
        const apply = applySpy.getMockImplementation()!;
        applySpy.mockImplementation(async (changes) => apply(changes.map((c) => (c.operation === 'delete' && c.dataId ? { ...c, dataId: [] } : c))));
        const error = (await changeGroup(ct, store, 'admins', { kind: 'existing', groupId: OTHER }, IDS).catch((e: unknown) => e)) as GroupChangeError;
        expect(error).toBeInstanceOf(GroupChangeError);
        expect(error.step).toBe('revoke');
        expect(error.cause).toBeInstanceOf(RevokedMoreError);
        expect((error.cause as RevokedMoreError).restored).toBe(true);
        expect((await ct.domainPermissions('group_role', 100)).find((r) => r.authId === del)?.dataId).toContain(1);
        expect((await accessOf(store)).groups.admins.groupId).toBe(OTHER);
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
            const run = changeGroup(ct, store, 'admins', { kind: 'existing', groupId: OTHER }, IDS).catch((e: unknown) => e);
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
        const error = await changeGroup(ct, store, 'admins', { kind: 'existing', groupId: OTHER }, IDS).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(GroupChangeError);
        expect((error as GroupChangeError).step).toBe('revoke');
        expect((error as GroupChangeError).oldGroupId).toBe(ADMINS);
        expect((error as GroupChangeError).newGroupId).toBe(OTHER);
        expect((await accessOf(store)).groups.admins.groupId).toBe(OTHER);
        expect((await ct.domainPermissions('group_role', 100)).length).toBeGreaterThan(0);

        applySpy.mockImplementation(apply);
        saveSpy.mockClear();
        const result = await changeGroup(ct, store, 'admins', { kind: 'existing', groupId: OTHER }, IDS, { from: ADMINS });
        expect(saveSpy).not.toHaveBeenCalled();
        expect(await ct.domainPermissions('group_role', 100)).toEqual([]);
        expect(await checkWith(ct, result)).toEqual([]);
    });

    it('a failed grant writes no access and revokes nothing; re-running does it all', async () => {
        const { ct, store, applySpy, log } = await setup();
        const apply = applySpy.getMockImplementation()!;
        applySpy.mockImplementationOnce(async () => {
            log.push('grant-failed');
            throw new Error('network');
        });
        const error = await changeGroup(ct, store, 'admins', { kind: 'existing', groupId: OTHER }, IDS).catch((e: unknown) => e);
        expect((error as GroupChangeError).step).toBe('grant');
        expect(log).toEqual(['grant-failed']);
        expect((await accessOf(store)).groups.admins.groupId).toBe(ADMINS);
        applySpy.mockImplementation(apply);
        await changeGroup(ct, store, 'admins', { kind: 'existing', groupId: OTHER }, IDS);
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
            const run = changeGroup(ct, store, 'admins', { kind: 'existing', groupId: OTHER }, IDS).catch((e: unknown) => e);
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
            const run = changeGroup(ct, store, 'admins', { kind: 'existing', groupId: OTHER }, IDS);
            await vi.runAllTimersAsync();
            const result = await run;
            expect(steps()).toEqual(['grant', 'save', 'revoke']);
            expect(result.groups.admins.groupId).toBe(OTHER);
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
        const error = (await changeGroup(ct, store, 'admins', { kind: 'new', name: 'WLAN-Admins neu' }, IDS, { members: [OPERATOR] }).catch((e: unknown) => e)) as GroupChangeError;
        expect(error.step).toBe('grant');
        const created = error.createdGroupId!;
        expect(created).toBeGreaterThan(0);
        expect((await ct.groupMembers(created)).map((m) => m.id)).toEqual([OPERATOR]);
        applySpy.mockImplementation(apply);
        const result = await changeGroup(ct, store, 'admins', { kind: 'existing', groupId: created }, IDS);
        expect(result.groups.admins.groupId).toBe(created);
        expect(await checkWith(ct, result)).toEqual([]);
    });

    it('refuses the same group and the other role’s group before writing anything', async () => {
        const { ct, store, log } = await setup();
        for (const [role, groupId, reason] of [
            ['admins', ADMINS, 'same'],
            ['admins', MANAGERS, 'other'],
            ['guestManagers', ADMINS, 'other'],
        ] as const) {
            const error = (await changeGroup(ct, store, role, { kind: 'existing', groupId }, IDS).catch((e: unknown) => e)) as GroupChangeError;
            expect(error.step).toBe('prepare');
            expect(error.cause).toBeInstanceOf(InvalidTargetError);
            expect((error.cause as InvalidTargetError).reason).toBe(reason);
        }
        expect(log).toEqual([]);
    });
});
