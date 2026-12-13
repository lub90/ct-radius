import { describe, expect, it } from 'vitest';
import type { CtApi, PermissionChange } from 'ct-utils';
import type { RightsFinding } from '@/setup/check-rights';
import { repairChanges, revokeOne } from '@/setup/repair';
import { ACCESS, IDS, NO_API_USER, auth, check, granted, instance, notOk, tableChanges } from './rights-fixture';

describe('repairChanges', () => {
    it('grants exactly the table from nothing, all save, and the check is ok afterwards', async () => {
        const ct = instance();
        const changes = repairChanges(await check(ct), IDS, ACCESS);
        expect(changes.every((c) => c.operation === 'save')).toBe(true);
        const norm = (cs: PermissionChange[]) => cs.map((c) => JSON.stringify({ ...c, dataId: c.dataId ? [...c.dataId].sort() : undefined })).sort();
        expect(norm(changes)).toEqual(norm(tableChanges()));
        await ct.applyPermissions(changes);
        expect(notOk(await check(ct))).toEqual([]);
    });

    it('grants only the missing right and never touches extras', async () => {
        const ct = instance();
        await granted(ct, (c) => (c.domainId === 110 && c.authId === auth('ctradius:delete custom data') ? null : c));
        await ct.applyPermissions([{ domainType: 'group_role', domainId: 120, operation: 'save', authId: auth('ctradius:edit custom data'), dataId: [1] }]);
        const changes = repairChanges(await check(ct), IDS, ACCESS);
        expect(changes).toEqual([{ domainType: 'group_role', domainId: 110, operation: 'save', authId: auth('ctradius:delete custom data'), dataId: [3] }]);
        await ct.applyPermissions(changes);
        expect(notOk(await check(ct)).map((f) => f.kind)).toEqual(['extra']);
    });

    it('never contains delete or replace, skips unknown and a missing api user', () => {
        const findings: RightsFinding[] = [
            { kind: 'extra', holder: { groupId: 12, roleId: 120, name: 'x' }, right: 'ctradius:edit custom data', category: 'settings', revoke: { domainType: 'group_role', domainId: 120, operation: 'delete', authId: auth('ctradius:edit custom data'), dataId: [1] } },
            { kind: 'unknown', holder: 'admins', roleId: 100, right: 'ctradius:view', category: undefined },
            { kind: 'missing', holder: 'apiUser', right: 'ctradius:view' },
            { kind: 'missing', holder: 'admins', roleId: 100, right: 'ctradius:edit custom data', category: 'settings' },
            { kind: 'missing', holder: 'admins', roleId: 100, right: 'ctradius:edit custom data', category: 'access' },
            { kind: 'missing', holder: 'guestManagers', roleId: 110, right: 'ctradius:edit custom data', category: 'settings' },
        ];
        expect(repairChanges(findings, IDS, NO_API_USER)).toEqual([
            { domainType: 'group_role', domainId: 100, operation: 'save', authId: auth('ctradius:edit custom data'), dataId: [1, 2] },
        ]);
    });
});

describe('revokeOne', () => {
    it('revokeOne removes exactly that selection and nothing else', async () => {
        const ct = instance();
        await granted(ct);
        const edit = auth('ctradius:edit custom data');
        await ct.applyPermissions([{ domainType: 'group_role', domainId: 120, operation: 'save', authId: edit, dataId: [1, 3] }]);
        const before = await ct.domainPermissions('group_role', 100);
        const finding = (await check(ct)).find((f) => f.kind === 'extra' && f.category === 'settings')!;
        await revokeOne(ct, finding);
        expect(await ct.domainPermissions('group_role', 120)).toEqual([{ authId: edit, dataId: [3] }]);
        expect(await ct.domainPermissions('group_role', 100)).toEqual(before);
        const after = notOk(await check(ct));
        expect(after.map((f) => [f.kind, f.category])).toEqual([['extra', 'guests']]);
    });

    it('refuses anything but an extra with a delete of a non-empty selection', async () => {
        const ct = instance();
        const edit = auth('ctradius:edit custom data');
        const base = { kind: 'extra' as const, holder: { name: 'x' }, right: 'ctradius:edit custom data' };
        await expect(revokeOne(ct, { ...base })).rejects.toThrow();
        await expect(revokeOne(ct, { ...base, kind: 'missing', revoke: { domainType: 'group_role', domainId: 1, operation: 'delete', authId: edit, dataId: [1] } })).rejects.toThrow();
        await expect(revokeOne(ct, { ...base, revoke: { domainType: 'group_role', domainId: 1, operation: 'delete', authId: edit } })).rejects.toThrow();
        await expect(revokeOne(ct, { ...base, revoke: { domainType: 'group_role', domainId: 1, operation: 'replace', authId: edit, dataId: [] } })).rejects.toThrow();
        await expect(revokeOne(ct, { ...base, revoke: { domainType: 'group_role', domainId: 1, operation: 'delete', authId: edit, dataId: [] } })).rejects.toThrow();
        await expect(revokeOne(ct, { ...base, revoke: { domainType: 'group_role', domainId: 1, operation: 'delete', authId: edit, dataId: [1, 3] } })).rejects.toThrow(/exactly one/);
    });

    async function withExtra() {
        const ct = instance();
        await granted(ct);
        const edit = auth('ctradius:edit custom data');
        await ct.applyPermissions([{ domainType: 'group_role', domainId: 120, operation: 'save', authId: edit, dataId: [1, 3] }]);
        const finding = (await check(ct)).find((f) => f.kind === 'extra' && f.category === 'settings')!;
        return { ct, edit, finding };
    }

    it('does nothing when the ID was already removed meanwhile', async () => {
        const { ct, edit, finding } = await withExtra();
        await ct.applyPermissions([{ domainType: 'group_role', domainId: 120, operation: 'delete', authId: edit, dataId: [1] }]);
        const calls: PermissionChange[][] = [];
        const spy: CtApi = Object.create(ct);
        spy.applyPermissions = async (changes) => void calls.push(changes);
        await expect(revokeOne(spy, finding)).rejects.toThrow(/already changed/);
        expect(calls).toEqual([]);
        expect(await ct.domainPermissions('group_role', 120)).toEqual([{ authId: edit, dataId: [3] }]);
    });

    it('grants vanished IDs back at once when ChurchTools removes more than the one ID', async () => {
        const { ct, edit, finding } = await withExtra();
        const calls: PermissionChange[][] = [];
        const greedy: CtApi = Object.create(ct);
        // A misbehaving ChurchTools: a delete with one ID drops the whole selection.
        greedy.applyPermissions = async (changes) => {
            calls.push(changes);
            await ct.applyPermissions(changes.map((c) => (c.operation === 'delete' ? { ...c, dataId: [] } : c)));
        };
        await expect(revokeOne(greedy, finding)).rejects.toThrow(/3 vanished and were granted back/);
        expect(calls[1]).toEqual([{ domainType: 'group_role', domainId: 120, operation: 'save', authId: edit, dataId: [3] }]);
        expect(await ct.domainPermissions('group_role', 120)).toEqual([{ authId: edit, dataId: [3] }]);
    });

    it('names the IDs it could not grant back when restoring fails', async () => {
        const { ct, finding } = await withExtra();
        const broken: CtApi = Object.create(ct);
        broken.applyPermissions = async (changes) => {
            if (changes.some((c) => c.operation === 'save')) throw new Error('network down');
            await ct.applyPermissions(changes.map((c) => ({ ...c, dataId: [] })));
        };
        const error = await revokeOne(broken, finding).catch((e: unknown) => e as Error);
        expect(error).toBeInstanceOf(Error);
        expect((error as Error).message).toMatch(/IDs 3 vanished and could NOT be granted back/);
        expect((error as Error).cause).toEqual(new Error('network down'));
        expect(await ct.domainPermissions('group_role', 120)).toEqual([]);
    });
});
