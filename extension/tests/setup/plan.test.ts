// Adapted from ct-pass-store extension/src/setup/plan.test.ts (steps of ct-radius, no backend, key or OAuth)
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SCHEMA_VERSION, type Access } from '@/model/schemas';
import { adminsGroupId, nextStep, STEPS, type SetupFacts } from '@/setup/plan';
import { findCreated, newSession, type SetupSession } from '@/setup/session';

const ACCESS: Access = { schema: SCHEMA_VERSION, revision: 1, groups: { admins: { groupId: 10 }, guestManagers: { groupId: 11 } }, apiUser: { personId: 9 } };
const GROUPS_ONLY: Access = { schema: ACCESS.schema, revision: 1, groups: ACCESS.groups };
const ALL = { settings: true, access: true, guests: true };
const SETTINGS = {
    values: { allowedVlans: [], defaultVlan: 0, vlanRequired: false, passwordLength: 8, usernameLength: 6, usernamePrefix: 'g-', guestSSID: 'guest', slip: {} },
    expected: null,
};

const facts = (over: Partial<SetupFacts> = {}): SetupFacts => ({
    operator: { operator: true, superAdmin: true, missing: [] },
    categories: ALL,
    access: ACCESS,
    existingGroupIds: [10, 11],
    apiUserExists: true,
    settings: 'ok',
    ...over,
});
/** A session that has confirmed steps 3 to 5; `newSession()` has confirmed none. */
const session = (over: Partial<SetupSession> = {}): SetupSession => ({ ...newSession(), confirmed: { admins: true, managers: true, apiUser: true }, ...over });

describe('nextStep', () => {
    it('has the seven steps in order', () => {
        expect(STEPS).toEqual(['requirements', 'categories', 'admins', 'managers', 'apiUser', 'settings', 'done']);
    });

    it('a fresh instance starts at requirements, then categories', () => {
        const fresh = facts({
            operator: { operator: false, superAdmin: true, missing: ['view'] },
            categories: { settings: false, access: false, guests: false },
            access: null,
            existingGroupIds: [],
            apiUserExists: false,
            settings: 'missing',
        });
        expect(nextStep(fresh, session())).toBe('requirements');
        expect(nextStep({ ...fresh, operator: { operator: true, superAdmin: true, missing: [] } }, session())).toBe('categories');
    });

    it('a non-operator stays at requirements whatever else is done', () => {
        expect(nextStep(facts({ operator: { operator: false, superAdmin: false, missing: ['create custom category'] } }), session({ settings: SETTINGS }))).toBe('requirements');
    });

    it('a legacy install (settings and guests, no access) goes to categories, and with all categories to admins', () => {
        const legacy = facts({ categories: { settings: true, access: false, guests: true }, access: null, existingGroupIds: [], apiUserExists: false, settings: 'legacy' });
        expect(nextStep(legacy, session())).toBe('categories');
        expect(nextStep({ ...legacy, categories: ALL }, session())).toBe('admins');
    });

    it('the admin group chosen in this session leads to managers', () => {
        const f = facts({ access: null, existingGroupIds: [12], apiUserExists: false, settings: 'legacy' });
        expect(nextStep(f, session({ admins: { groupId: 12 } }))).toBe('managers');
        // ChurchTools wins: a session group that is gone is chosen again.
        expect(nextStep(facts({ access: null, existingGroupIds: [], settings: 'legacy' }), session({ admins: { groupId: 12 } }))).toBe('admins');
    });

    it('a stored admin group that still exists skips admins, a gone managers group repeats managers', () => {
        expect(nextStep(facts({ existingGroupIds: [10] }), session())).toBe('managers');
        expect(nextStep(facts({ existingGroupIds: [11] }), session())).toBe('admins');
    });

    it('access with both groups leads to apiUser', () => {
        expect(nextStep(facts({ access: GROUPS_ONLY, apiUserExists: false, settings: 'legacy' }), session())).toBe('apiUser');
        // The stored API user is gone.
        expect(nextStep(facts({ apiUserExists: false }), session())).toBe('apiUser');
    });

    it('everything but settings: settings, then done once this session holds them', () => {
        for (const state of ['missing', 'legacy', 'invalid'] as const) {
            expect(nextStep(facts({ settings: state }), session())).toBe('settings');
            expect(nextStep(facts({ settings: state }), session({ settings: SETTINGS }))).toBe('done');
        }
    });

    it('a set-up install shows every step again until it is confirmed in this run', () => {
        const confirmed: SetupSession['confirmed'] = {};
        const next = () => nextStep(facts(), session({ confirmed, settings: SETTINGS }));
        expect(next()).toBe('admins');
        confirmed.admins = true;
        expect(next()).toBe('managers');
        confirmed.managers = true;
        expect(next()).toBe('apiUser');
        confirmed.apiUser = true;
        expect(next()).toBe('done');
        expect(newSession().confirmed).toEqual({});
    });

    it('the admin group picked in this run counts over the stored one', () => {
        const f = facts({ existingGroupIds: [10, 11, 12] });
        expect(adminsGroupId(f, session({ admins: { groupId: 12 } }))).toBe(12);
        expect(adminsGroupId(f, session())).toBe(10);
        expect(adminsGroupId(facts(), session({ admins: { groupId: 12 } }))).toBe(10); // gone meanwhile
    });

    it('a set-up install (settings ok) runs again: settings prefilled, then done', () => {
        expect(nextStep(facts(), session())).toBe('settings');
        expect(nextStep(facts(), session({ settings: SETTINGS }))).toBe('done');
    });
});

describe('session', () => {
    it('is never stored: no toJSON, no storage in the module', () => {
        const s = newSession();
        expect('toJSON' in s).toBe(false);
        const source = readFileSync('src/setup/session.ts', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
        expect(source).not.toMatch(/JSON\.stringify|toJSON|Storage/);
    });

    it('finds created objects by type and name', () => {
        const s = newSession();
        s.created.push({ type: 'group', name: 'WLAN-Admins', id: 10 });
        expect(findCreated(s, 'group', 'WLAN-Admins')?.id).toBe(10);
        expect(findCreated(s, 'category', 'WLAN-Admins')).toBeUndefined();
    });
});
