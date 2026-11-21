import { describe, expect, it } from 'vitest';
import type { PermissionCatalog } from 'ct-utils';
import { RIGHTS, changesFor, rowsFor, type RightIds } from '@/setup/rights';

const KEYS = [
    'ctradius:view', 'ctradius:view custom category', 'ctradius:view custom data', 'ctradius:create custom data',
    'ctradius:edit custom data', 'ctradius:delete custom data', 'churchgroup:view group',
];
const catalog = (): PermissionCatalog => new Map(KEYS.map((k, i) => [k, 100 + i]));
const ids = (over: Partial<RightIds> = {}): RightIds => ({
    catalog: catalog(), categories: { settings: 1, access: 2, guests: 3 }, managersGroupId: 77, ...over,
});
const auth = (k: string): number => catalog().get(k)!;
const find = (cs: ReturnType<typeof changesFor>, k: string) => cs.filter((c) => c.authId === auth(k));
const data = (cs: ReturnType<typeof changesFor>, k: string) => [...(find(cs, k)[0]?.dataId ?? [])].sort();
const bad = changesFor as unknown as (...a: unknown[]) => unknown;

describe('RIGHTS', () => {
    it('lists the operator but with no flag rights', () => {
        expect(rowsFor('operator').every((r) => r.on !== null)).toBe(true);
        expect(RIGHTS.every((r) => r.module === 'ctradius' || r.key === 'view group')).toBe(true);
    });
});

describe('changesFor', () => {
    it('gives managers create custom data on guests only and nothing on access', () => {
        const cs = changesFor('guestManagers', { kind: 'group', roleIds: [5] }, ids());
        expect(find(cs, 'ctradius:create custom data')).toEqual([
            { domainType: 'group_role', domainId: 5, operation: 'save', authId: auth('ctradius:create custom data'), dataId: [3] },
        ]);
        expect(cs.some((c) => c.dataId?.includes(2))).toBe(false);
        expect(data(cs, 'ctradius:view custom data')).toEqual([1, 3]);
        expect(find(cs, 'churchgroup:view group')).toEqual([]);
    });
    it('gives the api user only view rights on settings and guests', () => {
        const cs = changesFor('apiUser', { kind: 'person', personId: 9 }, ids());
        expect(cs.map((c) => c.authId).sort()).toEqual([auth('ctradius:view custom category'), auth('ctradius:view custom data')]);
        expect(cs.every((c) => c.domainType === 'person' && c.domainId === 9 && c.operation === 'save')).toBe(true);
        expect(cs.every((c) => JSON.stringify(c.dataId) === '[1,3]')).toBe(true);
    });
    it('gives admins view group on the managers group and edit on settings, access, guests', () => {
        const cs = changesFor('admins', { kind: 'group', roleIds: [5, 6] }, ids());
        expect(find(cs, 'churchgroup:view group').map((c) => [c.domainId, c.dataId])).toEqual([[5, [77]], [6, [77]]]);
        expect(data(cs, 'ctradius:edit custom data')).toEqual([1, 2, 3]);
        expect(data(cs, 'ctradius:create custom data')).toEqual([3]);
        expect(data(cs, 'ctradius:view custom data')).toEqual([1, 2, 3]);
        expect(find(cs, 'ctradius:view')[0]!).not.toHaveProperty('dataId');
        expect(cs.every((c) => c.operation === 'save')).toBe(true);
    });
    it('throws when a catalog key is missing, before returning anything', () => {
        const c = catalog();
        c.delete('ctradius:delete custom data');
        expect(() => changesFor('admins', { kind: 'group', roleIds: [5] }, ids({ catalog: c }))).toThrow(/delete custom data/);
    });
    it('throws for a missing managers group id, empty roles, and a wrong target', () => {
        expect(() => changesFor('admins', { kind: 'group', roleIds: [5] }, ids({ managersGroupId: undefined }))).toThrow(/managersGroup/);
        expect(() => changesFor('admins', { kind: 'group', roleIds: [] }, ids())).toThrow();
        expect(() => bad('apiUser', { kind: 'group', roleIds: [5] }, ids())).toThrow();
        expect(() => bad('operator', { kind: 'person', personId: 1 }, ids())).toThrow();
    });
});
