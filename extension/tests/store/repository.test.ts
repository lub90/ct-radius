import { MemoryKv } from 'ct-utils';
import { describe, expect, it } from 'vitest';
import { ConflictError, RadiusStore } from '@/store/repository';
import type { GuestUser } from '@/model/schemas';
import { LEGACY } from '../model/schemas.test';

const cats = { settings: [] as string[], access: [] as string[], guests: [] as string[] };
const seeded = (over: Partial<typeof cats> = {}) => new MemoryKv({ ...cats, ...over });
const current = { ...LEGACY, schema: 1, revision: 4, slip: {} };
const settingsInput = { ...LEGACY, slip: {} };

describe('readSettings', () => {
    it('missing without a value', async () => {
        expect(await new RadiusStore(seeded()).readSettings()).toEqual({ state: 'missing' });
    });
    it('legacy for today\'s value', async () => {
        const r = await new RadiusStore(seeded({ settings: [JSON.stringify(LEGACY)] })).readSettings();
        expect(r).toMatchObject({ state: 'legacy', value: LEGACY });
    });
    it('ok with schema 1', async () => {
        const r = await new RadiusStore(seeded({ settings: [JSON.stringify(current)] })).readSettings();
        expect(r).toMatchObject({ state: 'ok', value: { revision: 4, slip: {} } });
    });
    it('newer with schema 2', async () => {
        const r = await new RadiusStore(seeded({ settings: [JSON.stringify({ ...current, schema: 2 })] })).readSettings();
        expect(r).toEqual({ state: 'newer', schema: 2 });
    });
    it('duplicates with two values', async () => {
        const r = await new RadiusStore(seeded({ settings: [JSON.stringify(current), JSON.stringify(LEGACY)] })).readSettings();
        expect(r.state).toBe('duplicates');
        if (r.state === 'duplicates') expect(r.valueIds).toHaveLength(2);
    });
    it('invalid for broken JSON, non-objects and bad fields', async () => {
        for (const text of ['nope', '[]', JSON.stringify({ ...LEGACY, passwordLength: 0 }), JSON.stringify({ ...current, revision: 'x' })]) {
            const r = await new RadiusStore(seeded({ settings: [text] })).readSettings();
            expect(r.state).toBe('invalid');
            if (r.state === 'invalid') expect(r.issues.length).toBeGreaterThan(0);
        }
    });
});

describe('readAccess', () => {
    it('is invalid without schema (no legacy form)', async () => {
        const r = await new RadiusStore(seeded({ access: [JSON.stringify({ groups: {} })] })).readAccess();
        expect(r.state).toBe('invalid');
    });
});

describe('saveSettings', () => {
    it('creates with revision 1, then increments', async () => {
        const kv = seeded();
        const store = new RadiusStore(kv);
        const first = await store.saveSettings(settingsInput, null);
        expect(first).toMatchObject({ schema: 1, revision: 1, slip: {} });
        const second = await store.saveSettings({ ...settingsInput, guestSSID: 'other' }, 1);
        expect(second.revision).toBe(2);
        expect(await store.readSettings()).toMatchObject({ state: 'ok', value: { revision: 2, guestSSID: 'other' } });
        expect(await kv.values('settings')).toHaveLength(1);
    });
    it('overwrites a legacy value in place when expectedRevision is null', async () => {
        const kv = seeded({ settings: [JSON.stringify(LEGACY)] });
        const store = new RadiusStore(kv);
        const saved = await store.saveSettings(settingsInput, null);
        expect(saved.revision).toBe(1);
        expect(await kv.values('settings')).toHaveLength(1);
        expect((await store.readSettings()).state).toBe('ok');
    });
    it('throws ConflictError on a stale revision and writes nothing', async () => {
        const kv = seeded({ settings: [JSON.stringify(current)] });
        const store = new RadiusStore(kv);
        await expect(store.saveSettings(settingsInput, 3)).rejects.toBeInstanceOf(ConflictError);
        await expect(store.saveSettings(settingsInput, null)).rejects.toBeInstanceOf(ConflictError);
        expect(kv.writes).toHaveLength(0);
    });
    it('never touches duplicates or newer', async () => {
        const dup = seeded({ settings: [JSON.stringify(current), JSON.stringify(current)] });
        await expect(new RadiusStore(dup).saveSettings(settingsInput, 4)).rejects.toThrow();
        const newer = seeded({ settings: [JSON.stringify({ ...current, schema: 2 })] });
        await expect(new RadiusStore(newer).saveSettings(settingsInput, null)).rejects.toThrow();
        expect(dup.writes).toHaveLength(0);
        expect(newer.writes).toHaveLength(0);
    });
});

describe('saving over an invalid value with expectedRevision null', () => {
    it('overwrites invalid settings in place', async () => {
        const kv = seeded({ settings: ['not json'] });
        const store = new RadiusStore(kv);
        const id = (await kv.values('settings'))[0]!.id;
        expect((await store.saveSettings(settingsInput, null)).revision).toBe(1);
        const after = await kv.values('settings');
        expect(after).toHaveLength(1);
        expect(after[0]!.id).toBe(id);
        expect(await store.readSettings()).toMatchObject({ state: 'ok', valueId: id, value: { revision: 1 } });
    });
    it('overwrites invalid access in place', async () => {
        const kv = seeded({ access: [JSON.stringify({ groups: {} })] });
        const store = new RadiusStore(kv);
        const id = (await kv.values('access'))[0]!.id;
        const input = { groups: { admins: { groupId: 1 }, guestManagers: { groupId: 2 } } };
        expect((await store.saveAccess(input, null)).revision).toBe(1);
        const after = await kv.values('access');
        expect(after).toHaveLength(1);
        expect(after[0]!.id).toBe(id);
        expect(await store.readAccess()).toMatchObject({ state: 'ok', valueId: id });
    });
    it('still conflicts on an ok value without writing', async () => {
        const kv = seeded({ settings: [JSON.stringify(current)] });
        await expect(new RadiusStore(kv).saveSettings(settingsInput, null)).rejects.toBeInstanceOf(ConflictError);
        expect(kv.writes).toHaveLength(0);
    });
});

describe('saveAccess', () => {
    const input = { groups: { admins: { groupId: 1 }, guestManagers: { groupId: 2 } } };
    it('creates and increments', async () => {
        const store = new RadiusStore(seeded());
        expect((await store.saveAccess(input, null)).revision).toBe(1);
        expect((await store.saveAccess({ ...input, apiUser: { personId: 5 } }, 1)).revision).toBe(2);
        expect(await store.readAccess()).toMatchObject({ state: 'ok', value: { apiUser: { personId: 5 } } });
    });
    it('conflicts on a stale revision', async () => {
        const store = new RadiusStore(seeded());
        await store.saveAccess(input, null);
        await expect(store.saveAccess(input, 0)).rejects.toBeInstanceOf(ConflictError);
    });
});

describe('guests', () => {
    const base = { username: 'g-abc', password: 'pw1!', valid: { from: new Date('2026-01-01T10:00:00Z'), to: new Date('2026-01-02T10:00:00Z') } };
    it('lists broken values as guest null with issues', async () => {
        const store = new RadiusStore(seeded({ guests: [JSON.stringify({ username: '' }), 'not json'] }));
        const list = await store.listGuests();
        expect(list).toHaveLength(2);
        for (const e of list) {
            expect(e.guest).toBeNull();
            expect(e.issues?.length).toBeGreaterThan(0);
        }
        expect(list[1]?.raw).toBe('not json');
    });
    it('writes dates as ISO strings and round-trips', async () => {
        const kv = seeded();
        const store = new RadiusStore(kv);
        const e = await store.createGuest(base);
        expect(JSON.parse((await kv.values('guests'))[0]!.value).valid).toEqual({ from: '2026-01-01T10:00:00.000Z', to: '2026-01-02T10:00:00.000Z' });
        expect(e.guest?.valid.to).toEqual(base.valid.to);
    });
    it('round-trips a permanent guest with valid.to null', async () => {
        const kv = seeded();
        const store = new RadiusStore(kv);
        const perm: GuestUser = { ...base, valid: { from: base.valid.from, to: null } };
        const e = await store.createGuest(perm);
        expect(JSON.parse((await kv.values('guests'))[0]!.value).valid.to).toBeNull();
        expect(e.guest?.valid.to).toBeNull();
        expect((await store.listGuests())[0]?.guest?.valid.to).toBeNull();
    });
    it('updates and deletes by value id', async () => {
        const store = new RadiusStore(seeded());
        const e = await store.createGuest(base);
        const u = await store.updateGuest(e.valueId, { ...base, comment: 'hi' });
        expect(u.guest?.comment).toBe('hi');
        await store.deleteGuest(e.valueId);
        expect(await store.listGuests()).toEqual([]);
    });
});
