import { afterEach, describe, expect, it, vi } from 'vitest';
import { CtForbiddenError, MemoryKv } from 'ct-utils';
import { SCHEMA_VERSION } from '@/model/schemas';
import { ensureGroup, suggestGroups, writeAccess } from '@/setup/provision/groups';
import { RadiusStore } from '@/store/repository';
import { ADMINS, IDS, MANAGERS, OPERATOR, OTHER, auth, instance } from '../rights-fixture';

afterEach(() => vi.useRealTimers());

describe('ensureGroup (copied from ct-pass-store)', () => {
    it('a 403 right after creating a group is retried until its roles are readable', async () => {
        vi.useFakeTimers();
        const ct = instance();
        const roles = vi.spyOn(ct, 'groupRoles').mockRejectedValueOnce(new CtForbiddenError()).mockRejectedValueOnce(new CtForbiddenError());
        const done = ensureGroup(ct, { kind: 'new', name: 'WLAN-Admins' }, [OPERATOR]);
        await vi.advanceTimersByTimeAsync(1000 + 2000);
        const result = await done;
        expect(roles).toHaveBeenCalledTimes(3);
        expect(result.createdBySetup).toBe(true);
        expect(result.roleIds.length).toBeGreaterThan(0);
        // The operator is the new group's first member.
        expect(ct.memberRoles(result.groupId).map((m) => m.personId)).toEqual([OPERATOR]);
    });
});

describe('suggestGroups', () => {
    it('offers a group whose role was granted "edit custom data" on settings by hand (admins)', async () => {
        const ct = instance();
        await ct.applyPermissions([{ domainType: 'group_role', domainId: 120, operation: 'save', authId: auth('ctradius:edit custom data'), dataId: [IDS.categories.settings] }]);
        const groups = await suggestGroups(ct, IDS, 'admins');
        // The operator is no member of „Technik“ and has no „view group“: the name comes from the group details.
        expect(groups).toEqual([{ id: OTHER, name: 'Technik', memberCount: null }]);
        expect(await suggestGroups(ct, IDS, 'guestManagers')).toEqual([]);
    });

    it('offers managers the groups holding "create custom data" on guests, with the member count when readable', async () => {
        const ct = instance({ viewAllGroups: true });
        await ct.applyPermissions([
            { domainType: 'group_role', domainId: 110, operation: 'save', authId: auth('ctradius:create custom data'), dataId: [IDS.categories.guests] },
            { domainType: 'group_role', domainId: 120, operation: 'save', authId: auth('ctradius:create custom data'), dataId: [-1] },
        ]);
        const groups = await suggestGroups(ct, IDS, 'guestManagers');
        expect(groups.map((g) => g.id).sort()).toEqual([MANAGERS, OTHER]);
        expect(groups.find((g) => g.id === MANAGERS)).toEqual({ id: MANAGERS, name: 'WLAN-Verwalter', memberCount: 1 });
    });

    it('a personal grant or the super admin origin is no group to offer', async () => {
        const ct = instance();
        await ct.applyPermissions([{ domainType: 'person', domainId: 2, operation: 'save', authId: auth('ctradius:edit custom data'), dataId: [IDS.categories.settings] }]);
        expect(await suggestGroups(ct, IDS, 'admins')).toEqual([]);
    });
});

describe('writeAccess', () => {
    it('creates access with the groups, then keeps them when the API user is added (with the loaded revision)', async () => {
        const store = new RadiusStore(new MemoryKv({ settings: [], access: [], guests: [] }));
        const groups = { admins: { groupId: ADMINS }, guestManagers: { groupId: MANAGERS } };
        expect(await writeAccess(store, { groups })).toEqual({ schema: SCHEMA_VERSION, revision: 1, groups });
        expect(await writeAccess(store, { apiUser: { personId: 9 } })).toEqual({ schema: SCHEMA_VERSION, revision: 2, groups, apiUser: { personId: 9 } });
        const changed = { ...groups, admins: { groupId: OTHER } };
        expect(await writeAccess(store, { groups: changed })).toEqual({ schema: SCHEMA_VERSION, revision: 3, groups: changed, apiUser: { personId: 9 } });
    });

    it('overwrites an invalid value in place; an API user without groups is refused', async () => {
        const kv = new MemoryKv({ settings: [], access: ['{"broken":true}'], guests: [] });
        const store = new RadiusStore(kv);
        await expect(writeAccess(store, { apiUser: { personId: 9 } })).rejects.toThrow();
        const groups = { admins: { groupId: ADMINS }, guestManagers: { groupId: MANAGERS } };
        await writeAccess(store, { groups });
        expect(await kv.values('access')).toHaveLength(1);
    });
});
