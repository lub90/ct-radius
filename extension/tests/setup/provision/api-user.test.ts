import { describe, expect, it } from 'vitest';
import { MemoryKv } from 'ct-utils';
import { apiUserExists, saveApiUser } from '@/setup/provision/api-user';
import { writeAccess } from '@/setup/provision/groups';
import { RadiusStore } from '@/store/repository';
import { ADMINS, API_USER, MANAGERS, instance } from '../rights-fixture';

describe('saveApiUser', () => {
    it('adds the API user to access and keeps both groups', async () => {
        const store = new RadiusStore(new MemoryKv({ settings: [], access: [], guests: [] }));
        const groups = { admins: { groupId: ADMINS }, guestManagers: { groupId: MANAGERS } };
        await writeAccess(store, { groups });
        const access = await saveApiUser(store, API_USER);
        expect(access).toMatchObject({ groups, apiUser: { personId: API_USER }, revision: 2 });
        // Picking another person replaces it.
        expect((await saveApiUser(store, 4)).apiUser).toEqual({ personId: 4 });
    });

    it('is refused while access holds no groups', async () => {
        const store = new RadiusStore(new MemoryKv({ settings: [], access: [], guests: [] }));
        await expect(saveApiUser(store, API_USER)).rejects.toThrow();
    });
});

describe('apiUserExists', () => {
    it('is true for a person ChurchTools has, false for a deleted one', async () => {
        const ct = instance();
        expect(await apiUserExists(ct, API_USER)).toBe(true);
        expect(await apiUserExists(ct, 999)).toBe(false);
    });
});
