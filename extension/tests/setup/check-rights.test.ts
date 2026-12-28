// Adapted from ct-pass-store extension/src/setup/check-rights.test.ts
import { describe, expect, it } from 'vitest';
import { CtForbiddenError, type CtApi } from 'ct-utils';
import { changesFor } from '@/setup/rights';
import { checkRights, loadRightsInput, type RightsFinding, type RightsInput } from '@/setup/check-rights';
import { ACCESS, ADMINS, API_USER, IDS, MANAGERS, NO_API_USER, OPERATOR, OTHER, auth, check, granted, instance, notOk } from './rights-fixture';

describe('checkRights', () => {
    it('reports only ok when the table is granted', async () => {
        const ct = instance();
        await granted(ct);
        const findings = await check(ct);
        expect(findings.length).toBeGreaterThan(0);
        expect(notOk(findings)).toEqual([]);
        expect(findings.some((f) => f.holder === 'apiUser' && f.right === 'ctradius:view')).toBe(true);
        expect(findings.some((f) => f.holder === 'admins' && f.right === 'churchgroup:view group')).toBe(true);
    });

    it('reports one missing manager right', async () => {
        const ct = instance();
        await granted(ct, (c) => (c.domainId === 110 && c.authId === auth('ctradius:delete custom data') ? null : c));
        expect(notOk(await check(ct))).toEqual([
            { kind: 'missing', holder: 'guestManagers', roleId: 110, right: 'ctradius:delete custom data', category: 'guests' },
        ]);
    });

    it('a missing category of a merged right is one finding for that category only', async () => {
        const ct = instance();
        await granted(ct, (c) => (c.domainId === 101 && c.authId === auth('ctradius:edit custom data') ? { ...c, dataId: [3] } : c));
        expect(notOk(await check(ct))).toEqual([{ kind: 'missing', holder: 'admins', roleId: 101, right: 'ctradius:edit custom data', category: 'settings' }]);
    });

    it.each([['the operator and others', [OPERATOR, 2]], ['the operator only', [OPERATOR]], ['nobody', []]])('reports the admins\' former right to edit access as an extra to revoke, held by %s', async (_, memberIds) => {
        const ct = instance({ groups: [{ id: ADMINS, name: 'WLAN Admins', memberIds }, { id: MANAGERS, name: 'WLAN-Verwalter', memberIds: [3] }, { id: OTHER, name: 'Technik', memberIds: [4] }] });
        await granted(ct);
        const edit = auth('ctradius:edit custom data');
        await ct.applyPermissions([{ domainType: 'group_role', domainId: 100, operation: 'save', authId: edit, dataId: [2] }]);
        expect(notOk(await check(ct))).toEqual([
            expect.objectContaining({
                kind: 'extra', right: 'ctradius:edit custom data', category: 'access', holder: expect.objectContaining({ groupId: ADMINS, roleId: 100 }),
                revoke: { domainType: 'group_role', domainId: 100, operation: 'delete', authId: edit, dataId: [2] },
            }),
        ]);
    });

    it.each([['by the operator only', [OPERATOR]], ['by nobody', []]])('reports an extra right on access of the managers group, held %s', async (_, memberIds) => {
        const ct = instance({ groups: [{ id: ADMINS, name: 'WLAN Admins', memberIds: [2] }, { id: MANAGERS, name: 'WLAN-Verwalter', memberIds }, { id: OTHER, name: 'Technik', memberIds: [4] }] });
        await granted(ct);
        await ct.applyPermissions([{ domainType: 'group_role', domainId: 110, operation: 'save', authId: auth('ctradius:edit custom data'), dataId: [2] }]);
        expect(notOk(await check(ct))).toEqual([expect.objectContaining({ kind: 'extra', category: 'access', holder: expect.objectContaining({ groupId: MANAGERS, roleId: 110 }) })]);
    });

    it.each([['only the operator as member is not reported', [OPERATOR], 0], ['another member is reported', [OPERATOR, 4], 1]])('a group outside the table with %s', async (_, memberIds, extras) => {
        const ct = instance({ groups: [{ id: ADMINS, name: 'WLAN Admins', memberIds: [2] }, { id: MANAGERS, name: 'WLAN-Verwalter', memberIds: [3] }, { id: OTHER, name: 'Technik', memberIds }] });
        await granted(ct);
        await ct.applyPermissions([{ domainType: 'group_role', domainId: 120, operation: 'save', authId: auth('ctradius:edit custom data'), dataId: [2] }]);
        expect(notOk(await check(ct))).toHaveLength(extras);
    });

    it('a former API user still reading settings and guests: two extras, each with an exact revoke', async () => {
        const ct = instance();
        await granted(ct);
        const view = auth('ctradius:view custom data');
        // Person 4 is the API user now; person 9 was it and keeps the rights.
        await ct.applyPermissions(changesFor('apiUser', { kind: 'person', personId: 4 }, IDS));
        const findings = notOk(await check(ct, { ...ACCESS, apiUser: { personId: 4 } }));
        expect(findings).toEqual(
            ([['settings', 1], ['guests', 3]] as const).map(([category, id]) => ({
                kind: 'extra', holder: { personId: API_USER, name: 'P9 X' }, right: 'ctradius:view custom data', category,
                revoke: { domainType: 'person', domainId: API_USER, operation: 'delete', authId: view, dataId: [id] },
            })),
        );
    });

    it('reports a hand-granted edit custom data on settings for another group as one extra with an exact delete', async () => {
        const ct = instance();
        await granted(ct);
        const edit = auth('ctradius:edit custom data');
        await ct.applyPermissions([
            { domainType: 'group_role', domainId: 120, operation: 'save', authId: edit, dataId: [1, 3] },
        ]);
        const extras = notOk(await check(ct)).filter((f) => f.category === 'settings');
        expect(extras).toEqual([
            {
                kind: 'extra',
                holder: { groupId: OTHER, roleId: 120, name: 'Technik (Leiter)' },
                right: 'ctradius:edit custom data',
                category: 'settings',
                revoke: { domainType: 'group_role', domainId: 120, operation: 'delete', authId: edit, dataId: [1] },
            },
        ]);
    });

    it('a table group holding a right beyond its rows is extra (managers editing settings)', async () => {
        const ct = instance();
        await granted(ct);
        const edit = auth('ctradius:edit custom data');
        await ct.applyPermissions([{ domainType: 'group_role', domainId: 110, operation: 'save', authId: edit, dataId: [1] }]);
        expect(notOk(await check(ct))).toEqual([
            {
                kind: 'extra',
                holder: { groupId: MANAGERS, roleId: 110, name: 'WLAN-Verwalter' },
                right: 'ctradius:edit custom data',
                category: 'settings',
                revoke: { domainType: 'group_role', domainId: 110, operation: 'delete', authId: edit, dataId: [1] },
            },
        ]);
    });

    it('finds an extra right of a table role without members', async () => {
        const ct = instance({ groups: [{ id: ADMINS, name: 'WLAN Admins', memberIds: [OPERATOR, 2] }, { id: MANAGERS, name: 'WLAN-Verwalter', memberIds: [] }, { id: OTHER, name: 'Technik', memberIds: [4] }] });
        await granted(ct);
        await ct.applyPermissions([{ domainType: 'group_role', domainId: 110, operation: 'save', authId: auth('ctradius:view custom data'), dataId: [2] }]);
        expect(notOk(await check(ct)).map((f) => [f.kind, f.right, f.category])).toEqual([['extra', 'ctradius:view custom data', 'access']]);
    });

    it('a person grant to an admin member and an api user write right are extra', async () => {
        const ct = instance();
        await granted(ct);
        const create = auth('ctradius:create custom data');
        await ct.applyPermissions([
            { domainType: 'person', domainId: 2, operation: 'save', authId: auth('ctradius:edit custom data'), dataId: [1] },
            { domainType: 'person', domainId: API_USER, operation: 'save', authId: create, dataId: [3] },
        ]);
        expect(notOk(await check(ct))).toEqual(
            expect.arrayContaining([
                expect.objectContaining({ kind: 'extra', holder: { personId: 2, name: 'P2 X' }, right: 'ctradius:edit custom data', category: 'settings' }),
                expect.objectContaining({ kind: 'extra', holder: { personId: API_USER, name: 'P9 X' }, right: 'ctradius:create custom data', category: 'guests', revoke: { domainType: 'person', domainId: API_USER, operation: 'delete', authId: create, dataId: [3] } }),
            ]),
        );
        expect(notOk(await check(ct))).toHaveLength(2);
    });

    it('does not report the operator’s own rights or the super admin origin', async () => {
        const ct = instance();
        await granted(ct);
        await ct.applyPermissions(
            ['view custom data', 'create custom data', 'edit custom data', 'delete custom data'].map((k) => ({ domainType: 'person' as const, domainId: OPERATOR, operation: 'save' as const, authId: auth(`ctradius:${k}`), dataId: [1, 2, 3] })),
        );
        expect(notOk(await check(ct))).toEqual([]);
    });

    describe.each(['view custom data', 'create custom data', 'edit custom data', 'delete custom data', 'edit custom category', 'delete custom category'])('%s', (key) => {
        const right = `ctradius:${key}`;
        const grant = (domainType: 'person' | 'group_role', domainId: number, dataId: number[]) => ({ domainType, domainId, operation: 'save' as const, authId: auth(right), dataId });

        it.each([['settings', 1], ['access', 2], ['guests', 3]] as const)('on %s: another group and a person are reported with a revoke of just that right', async (category, id) => {
            const ct = instance();
            await granted(ct);
            await ct.applyPermissions([grant('group_role', 120, [id]), grant('person', 3, [id])]);
            const revoke = (domainType: string, domainId: number) => ({ domainType, domainId, operation: 'delete', authId: auth(right), dataId: [id] });
            const findings = notOk(await check(ct));
            expect(findings).toHaveLength(2);
            expect(findings).toEqual(
                expect.arrayContaining([
                    { kind: 'extra', holder: { groupId: OTHER, roleId: 120, name: 'Technik (Leiter)' }, right, category, revoke: revoke('group_role', 120) },
                    { kind: 'extra', holder: { personId: 3, name: 'P3 X' }, right, category, revoke: revoke('person', 3) },
                ]),
            );
        });

        it('is not reported for the operator', async () => {
            const ct = instance();
            await granted(ct);
            await ct.applyPermissions([grant('person', OPERATOR, [1, 2, 3])]);
            expect(notOk(await check(ct))).toEqual([]);
        });

        it('whose holders can’t be read is unknown on every category', async () => {
            const ct = instance();
            await granted(ct);
            const failing: CtApi = Object.create(ct);
            failing.permissionHolders = async (authId, dataId) => {
                if (authId === auth(right)) throw new CtForbiddenError('Missing right: administer persons', 'administer persons');
                return ct.permissionHolders(authId, dataId);
            };
            expect(notOk(await check(failing)).map((f) => [f.kind, f.right, f.category])).toEqual(['settings', 'access', 'guests'].map((c) => ['unknown', right, c]));
        });
    });

    it.each([['edit custom category'], ['delete custom category']])('%s: the table gives it to nobody, so the table’s groups and the API user are reported too', async (key) => {
        const ct = instance();
        await granted(ct);
        const authId = auth(`ctradius:${key}`);
        await ct.applyPermissions([
            { domainType: 'group_role', domainId: 100, operation: 'save', authId, dataId: [3] },
            { domainType: 'group_role', domainId: 110, operation: 'save', authId, dataId: [-1] },
            { domainType: 'person', domainId: API_USER, operation: 'save', authId, dataId: [3] },
        ]);
        expect(notOk(await check(ct))).toHaveLength(3);
        expect(notOk(await check(ct)).map((f) => [typeof f.holder === 'object' && f.holder.name, f.right, f.category, f.revoke?.dataId])).toEqual(
            expect.arrayContaining([
                ['WLAN Admins', `ctradius:${key}`, 'guests', [3]],
                ['WLAN-Verwalter', `ctradius:${key}`, undefined, [-1]],
                ['P9 X', `ctradius:${key}`, 'guests', [3]],
            ]),
        );
    });

    it('an "all categories" (-1) grant: one finding revoking -1 on another group, no revoke where the table needs the right', async () => {
        const ct = instance();
        await granted(ct);
        const del = auth('ctradius:delete custom data');
        await ct.applyPermissions([
            { domainType: 'group_role', domainId: 120, operation: 'save', authId: del, dataId: [-1] },
            { domainType: 'group_role', domainId: 110, operation: 'save', authId: del, dataId: [-1] },
        ]);
        const extras = notOk(await check(ct));
        const of = (roleId: number) => extras.filter((f) => typeof f.holder === 'object' && f.holder.roleId === roleId);
        expect(of(120)).toEqual([
            { kind: 'extra', holder: { groupId: OTHER, roleId: 120, name: 'Technik (Leiter)' }, right: 'ctradius:delete custom data', revoke: { domainType: 'group_role', domainId: 120, operation: 'delete', authId: del, dataId: [-1] } },
        ]);
        expect(of(110).map((f) => [f.category, f.revoke])).toEqual([['settings', undefined], ['access', undefined]]);
        expect(extras).toHaveLength(3);
    });

    it('offers no revoke where the right comes both through the category and through -1', async () => {
        const ct = instance();
        await granted(ct);
        await ct.applyPermissions([{ domainType: 'group_role', domainId: 120, operation: 'save', authId: auth('ctradius:edit custom data'), dataId: [1, -1] }]);
        const extras = notOk(await check(ct));
        // settings: [1] and -1 both give it, one ID alone can't take it away; access and guests only through -1.
        expect(extras.map((f) => [f.category, f.revoke?.dataId])).toEqual([['settings', undefined], [undefined, [-1]]]);
    });

    describe('a role whose entitlement can’t be decided', () => {
        async function unreadManagers() {
            const ct = instance();
            await granted(ct);
            // Managers' role also holds create and delete on all categories: a table right through -1.
            await ct.applyPermissions(['create custom data', 'delete custom data'].map((k) => ({ domainType: 'group_role' as const, domainId: 110, operation: 'save' as const, authId: auth(`ctradius:${k}`), dataId: [-1] })));
            const failing: CtApi = Object.create(ct);
            failing.groupRoles = async (groupId) => {
                if (groupId === MANAGERS) throw new CtForbiddenError('Missing right: administer persons', 'administer persons');
                return ct.groupRoles(groupId);
            };
            return { failing, input: await loadRightsInput(failing, IDS, ACCESS) };
        }
        const revokesOn110 = (f: RightsFinding[]) => f.filter((x) => x.revoke?.domainId === 110 || (typeof x.holder === 'object' && x.holder.roleId === 110 && x.revoke));

        it('managers roles unread, the role seen through a holder: its group comes from the source, no revoke', async () => {
            const { input } = await unreadManagers();
            expect(input.domains.find((d) => d.domainId === 110)).toMatchObject({ domainType: 'group_role', groupId: MANAGERS });
            const findings = checkRights(input);
            expect(findings.filter((f) => f.holder === 'guestManagers').every((f) => f.kind === 'unknown')).toBe(true);
            expect(revokesOn110(findings)).toEqual([]);
        });

        it('without a group for the role: unknown, never extra, never a revoke', async () => {
            const { input } = await unreadManagers();
            const strip = <T extends { groupId?: number }>(x: T): T => ({ ...x, groupId: undefined });
            const blind: RightsInput = {
                ...input,
                domains: input.domains.map((d) => (d.domainId === 110 ? strip(d) : d)),
                holderLists: input.holderLists.map((l) =>
                    l.holders === 'unknown' ? l : { ...l, holders: l.holders.map((h) => ({ ...h, sources: h.sources?.map((s) => (s.domainType === 'group_role' && s.domainId === 110 ? (strip(s) as typeof s) : s)) })) },
                ),
            };
            const findings = checkRights(blind);
            const of110 = findings.filter((f) => typeof f.holder === 'object' && f.holder.roleId === 110);
            expect(of110.length).toBeGreaterThan(0);
            expect(of110.every((f) => f.kind === 'unknown' && f.revoke === undefined)).toBe(true);
            expect(revokesOn110(findings)).toEqual([]);
        });
    });

    it('every revoke deletes exactly one ID', async () => {
        const ct = instance();
        await granted(ct);
        const keys = ['create custom data', 'edit custom data', 'delete custom data', 'view custom data'];
        await ct.applyPermissions([
            ...keys.map((k) => ({ domainType: 'group_role' as const, domainId: 120, operation: 'save' as const, authId: auth(`ctradius:${k}`), dataId: [1, 2, 3] })),
            ...keys.map((k) => ({ domainType: 'person' as const, domainId: API_USER, operation: 'save' as const, authId: auth(`ctradius:${k}`), dataId: [-1] })),
        ]);
        const revokes = (await check(ct)).flatMap((f) => (f.revoke ? [f.revoke] : []));
        expect(revokes.length).toBeGreaterThan(0);
        expect(revokes.every((r) => r.operation === 'delete' && r.dataId?.length === 1)).toBe(true);
    });

    it('a category without a known ID is unknown, and its holders are not asked without one', async () => {
        const ct = instance();
        await granted(ct);
        const asked: (number | undefined)[] = [];
        const spy: CtApi = Object.create(ct);
        spy.permissionHolders = async (authId, dataId) => {
            asked.push(dataId);
            return ct.permissionHolders(authId, dataId);
        };
        const ids = { ...IDS, categories: { ...IDS.categories, access: undefined as unknown as number } };
        const findings = checkRights(await loadRightsInput(spy, ids, ACCESS));
        const accessExtras = findings.filter((f) => typeof f.holder === 'object' && f.category === 'access');
        expect(accessExtras.map((f) => [f.kind, f.right])).toEqual([
            ['unknown', 'ctradius:create custom data'], ['unknown', 'ctradius:edit custom data'], ['unknown', 'ctradius:delete custom data'], ['unknown', 'ctradius:view custom data'],
            ['unknown', 'ctradius:edit custom category'], ['unknown', 'ctradius:delete custom category'],
        ]);
        expect(findings.some((f) => f.kind === 'extra')).toBe(false);
        expect(asked.filter((d) => d === undefined)).toHaveLength(2); // only the operator check's two flag rights
    });

    it('reports a deleted managers group as group-missing', async () => {
        const ct = instance();
        await granted(ct);
        ct.setGroups([{ id: ADMINS, name: 'WLAN Admins', memberIds: [OPERATOR, 2] }, { id: OTHER, name: 'Technik', memberIds: [4] }]);
        const findings = notOk(await check(ct));
        expect(findings.filter((f) => f.holder === 'guestManagers')).toEqual([{ kind: 'group-missing', holder: 'guestManagers', right: '' }]);
    });

    it('a read failure is unknown for that holder, never ok', async () => {
        const ct = instance();
        await granted(ct);
        const failing: CtApi = Object.create(ct);
        failing.domainPermissions = async (type, id) => {
            if (type === 'group_role' && id === 110) throw new CtForbiddenError('Missing right: administer persons', 'administer persons');
            return ct.domainPermissions(type, id);
        };
        const findings = await check(failing);
        const managers = findings.filter((f) => f.holder === 'guestManagers');
        expect(managers.length).toBeGreaterThan(0);
        expect(managers.every((f) => f.kind === 'unknown')).toBe(true);
        expect(findings.filter((f) => f.holder === 'admins').every((f) => f.kind === 'ok')).toBe(true);
    });

    it('a network failure on the holder lists makes them unknown', async () => {
        const ct = instance();
        await granted(ct);
        const failing: CtApi = Object.create(ct);
        failing.permissionHolders = async () => {
            throw new TypeError('Failed to fetch');
        };
        const findings = await check(failing);
        expect(findings.filter((f) => f.kind === 'unknown').length).toBe(18); // six rights on three categories
        expect(findings.filter((f) => f.kind === 'unknown').every((f) => typeof f.holder === 'object')).toBe(true);
        expect(findings.some((f) => f.kind === 'extra')).toBe(false);
    });

    it('everything is unknown when the operator lacks administer persons', async () => {
        const ct = instance();
        await granted(ct);
        const findings = await check(ct.as(2));
        expect(findings.length).toBeGreaterThan(0);
        expect(findings.some((f) => f.kind === 'ok')).toBe(false);
    });

    it('a missing api user in access gives missing findings for apiUser', async () => {
        const ct = instance();
        await granted(ct);
        const findings = notOk(await check(ct, NO_API_USER));
        const missing = findings.filter((f) => f.kind === 'missing');
        expect(missing).toHaveLength(5);
        expect(missing.every((f) => f.holder === 'apiUser')).toBe(true);
        // The person who still holds the read rights is named (the page offers no revoke then, ruling R10).
        expect(findings.filter((f) => f.kind !== 'missing').map((f) => [f.kind, f.holder, f.right, f.category])).toEqual(
            ['settings', 'guests'].map((category) => ['extra', { personId: API_USER, name: 'P9 X' }, 'ctradius:view custom data', category]),
        );
    });
});

