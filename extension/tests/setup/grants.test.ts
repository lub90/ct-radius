import { CtForbiddenError, CtHttpError, type CtApi } from 'ct-utils';
import { describe, expect, it, vi } from 'vitest';
import type { Access } from '@/model/schemas';
import type { RightsFinding } from '@/setup/check-rights';
import { groupInfo, loadRecipients, missingRights, sameAccess, tableRights } from '@/setup/grants';
import { repairChanges } from '@/setup/repair';
import { ACCESS, ADMINS, API_USER, CATALOG, IDS, MANAGERS, NO_API_USER, OPERATOR, OTHER, auth, check, granted, instance } from './rights-fixture';

const VIEW_GROUP = 'churchgroup:view group';
const missing = (f: Partial<RightsFinding>): RightsFinding => ({ kind: 'missing', holder: 'admins', right: 'ctradius:view', ...f });
/** The forbidden answer ChurchTools gives for `/groups/{id}` of a group the operator isn't in. */
const forbidden = () => new CtForbiddenError('Missing right: view group', 'view group');

describe('tableRights', () => {
    it('gives each recipient its rows of the table, one entry per right', () => {
        const rights = tableRights();
        const of = (holder: 'admins' | 'guestManagers' | 'apiUser') => Object.fromEntries(rights[holder]!.map((r) => [r.right, r.managersGroup ? 'managersGroup' : r.categories]));
        const module = (key: string) => `ctradius:${key}`;
        const all = ['settings', 'access', 'guests'];
        expect(of('admins')).toEqual({
            [module('view')]: [], [module('view custom category')]: all, [module('view custom data')]: all,
            [module('create custom data')]: ['guests'], [module('edit custom data')]: ['settings', 'guests'], [module('delete custom data')]: ['guests'],
            [VIEW_GROUP]: 'managersGroup',
        });
        const noAccess = ['settings', 'guests'];
        expect(of('guestManagers')).toEqual({
            [module('view')]: [], [module('view custom category')]: noAccess, [module('view custom data')]: noAccess,
            [module('create custom data')]: ['guests'], [module('edit custom data')]: ['guests'], [module('delete custom data')]: ['guests'],
        });
        expect(of('apiUser')).toEqual({ [module('view')]: [], [module('view custom category')]: noAccess, [module('view custom data')]: noAccess });
    });
});

describe('missingRights', () => {
    it('lists exactly what a repair of the real check would grant, the managers group included', async () => {
        const ct = instance();
        await granted(ct, (c) => ([auth(VIEW_GROUP), auth('ctradius:edit custom data')].includes(c.authId) && c.domainId === 100 ? null : c));
        expect(missingRights(await check(ct), ACCESS)).toEqual({
            admins: [
                { right: 'ctradius:edit custom data', categories: ['settings', 'guests'], managersGroup: false },
                { right: VIEW_GROUP, categories: [], managersGroup: true },
            ],
        });
    });

    it('names exactly the recipients and rights a repair sends, with all three missing something', async () => {
        const ct = instance();
        await granted(ct, (c) => (c.authId === auth('ctradius:view custom data') || c.authId === auth(VIEW_GROUP) ? null : c));
        const findings = await check(ct);
        const categories = Object.entries(IDS.categories);
        const sent = repairChanges(findings, IDS, ACCESS).flatMap((c) =>
            (c.dataId ?? [undefined]).map((id) => [
                c.domainType === 'person' ? 'apiUser' : c.domainId === 110 ? 'guestManagers' : 'admins',
                [...CATALOG].find(([, authId]) => authId === c.authId)![0],
                c.authId === auth(VIEW_GROUP) ? 'managersGroup' : categories.find(([, i]) => i === id)?.[0],
            ].join(' ')),
        );
        const named = Object.entries(missingRights(findings, ACCESS)).flatMap(([holder, rights]) =>
            rights.flatMap((r) => (r.managersGroup ? ['managersGroup'] : r.categories).map((on) => `${holder} ${r.right} ${on}`)),
        );
        expect([...new Set(sent)].sort()).toEqual([...named].sort());
        expect(new Set(named.map((n) => n.split(' ')[0]))).toEqual(new Set(['admins', 'guestManagers', 'apiUser']));
    });

    it('the same right missing in two roles is named once', () => {
        const findings = [100, 101].map((roleId) => missing({ roleId, right: 'ctradius:edit custom data', category: 'guests' }));
        expect(missingRights(findings, ACCESS)).toEqual({ admins: [{ right: 'ctradius:edit custom data', categories: ['guests'], managersGroup: false }] });
    });

    it('leaves out what a repair skips: a group without roles, no API user yet, and everything not missing', () => {
        expect(missingRights([missing({}), missing({ holder: 'apiUser' })], NO_API_USER)).toEqual({});
        expect(missingRights([missing({ holder: 'apiUser' })], ACCESS)).toHaveProperty('apiUser');
        expect(missingRights([missing({ kind: 'unknown', roleId: 100 }), missing({ kind: 'extra', roleId: 100 }), missing({ kind: 'ok', roleId: 100 })], ACCESS)).toEqual({});
    });
});

describe('groupInfo', () => {
    it('reads name and member count', async () => {
        expect(await groupInfo(instance({ viewAllGroups: true }), ADMINS)).toEqual({ id: ADMINS, name: 'WLAN Admins', memberCount: 2 });
    });

    it('a group ChurchTools does not show: the name from the details, no count', async () => {
        const ct = instance();
        vi.spyOn(ct, 'group').mockRejectedValue(forbidden());
        expect(await groupInfo(ct, OTHER)).toEqual({ id: OTHER, name: 'Technik', memberCount: null });
    });

    it('any other error rejects, without falling back to the details', async () => {
        const ct = instance();
        vi.spyOn(ct, 'group').mockRejectedValue(new CtHttpError(500, 'HTTP 500'));
        const details = vi.spyOn(ct, 'groupDetails');
        await expect(groupInfo(ct, ADMINS)).rejects.toMatchObject({ status: 500 });
        expect(details).not.toHaveBeenCalled();
    });

    it('rejects when the details can’t be read either', async () => {
        const ct = instance();
        vi.spyOn(ct, 'group').mockRejectedValue(forbidden());
        vi.spyOn(ct, 'groupDetails').mockRejectedValue(forbidden());
        await expect(groupInfo(ct, ADMINS)).rejects.toBeInstanceOf(CtForbiddenError);
    });
});

describe('loadRecipients', () => {
    it('names both groups and the API user, and the managers group the admins’ right applies to', async () => {
        const recipients = await loadRecipients(instance({ viewAllGroups: true }), ACCESS, tableRights());
        expect(recipients.map((r) => ({ ...r, rights: undefined }))).toEqual([
            { holder: 'admins', id: ADMINS, name: 'WLAN Admins', memberCount: 2, managersGroup: { id: MANAGERS, name: 'WLAN-Verwalter' }, rights: undefined },
            { holder: 'guestManagers', id: MANAGERS, name: 'WLAN-Verwalter', memberCount: 1, rights: undefined },
            { holder: 'apiUser', id: API_USER, name: 'P9 X', rights: undefined },
        ]);
    });

    it('reads nobody who gets nothing', async () => {
        const ct = instance({ viewAllGroups: true });
        const login = vi.spyOn(ct, 'personLogin');
        expect((await loadRecipients(ct, ACCESS, { guestManagers: tableRights().guestManagers! })).map((r) => r.holder)).toEqual(['guestManagers']);
        expect(login).not.toHaveBeenCalled();
    });

    const named = (id: number, name: string) => (ct: CtApi) => {
        const group = ct.group.bind(ct);
        vi.spyOn(ct, 'group').mockImplementation(async (g) => (g === id ? { ...(await group(g)), name } : group(g)));
    };
    it.each([
        ['the admin group has no name', named(ADMINS, ' ')],
        ['the managers group has no name', named(MANAGERS, '')],
        ['the person has no name', (ct: CtApi) => void vi.spyOn(ct, 'personLogin').mockResolvedValue({ firstName: '', lastName: ' ' } as Awaited<ReturnType<CtApi['personLogin']>>)],
        ['the person can’t be read', (ct: CtApi) => void vi.spyOn(ct, 'personLogin').mockRejectedValue(new Error('offline'))],
    ])('rejects when %s', async (_, break_) => {
        const ct = instance({ viewAllGroups: true });
        break_(ct);
        await expect(loadRecipients(ct, ACCESS, tableRights())).rejects.toThrow();
    });

    it('rejects for the admins alone when the managers group can’t be named', async () => {
        const ct = instance({ viewAllGroups: true });
        named(MANAGERS, '')(ct);
        await expect(loadRecipients(ct, ACCESS, { admins: tableRights().admins! })).rejects.toThrow('no name');
    });

    it('rejects without an API user in access', async () => {
        await expect(loadRecipients(instance({ viewAllGroups: true }), NO_API_USER, tableRights())).rejects.toThrow('API user');
    });
});

describe('sameAccess', () => {
    const over: [string, Access][] = [
        ['revision', { ...ACCESS, revision: 1 }],
        ['admin group', { ...ACCESS, groups: { ...ACCESS.groups, admins: { groupId: OTHER } } }],
        ['managers group', { ...ACCESS, groups: { ...ACCESS.groups, guestManagers: { groupId: OTHER } } }],
        ['API user', { ...ACCESS, apiUser: { personId: OPERATOR } }],
        ['API user (none)', NO_API_USER],
    ];
    it('is true for an equal value', () => expect(sameAccess(ACCESS, structuredClone(ACCESS))).toBe(true));
    it.each(over)('is false for another %s', (_, other) => {
        expect(sameAccess(ACCESS, other)).toBe(false);
        expect(sameAccess(other, ACCESS)).toBe(false);
    });
});
