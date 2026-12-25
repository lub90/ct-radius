import { MemoryKv } from 'ct-utils';
import { describe, expect, it, vi } from 'vitest';
import { saveGuest } from '@/guests/saveGuest';
import { GuestUserSchema } from '@/model/schemas';
import { RadiusStore } from '@/store/repository';

const raw = (username: string, extra: object = {}) =>
    JSON.stringify({ username, password: 'abcdefg1!', valid: { from: '2026-11-01T09:00:00.000Z', to: '2026-12-01T09:00:00.000Z' }, ...extra });
const guest = (username: string, extra: object = {}) => GuestUserSchema.parse(JSON.parse(raw(username, extra)));
const makeStore = (...values: string[]) => new RadiusStore(new MemoryKv({ settings: [], access: [], guests: values }));
const names = async (store: RadiusStore) => (await store.listGuests()).map((e) => e.guest?.username ?? e.raw);
const open = async (store: RadiusStore, valueId = 1) => (await store.listGuests()).find((e) => e.valueId === valueId)!;

/** Runs `act` right after the next own write, before the second check reads. */
function afterWrite(store: RadiusStore, method: 'createGuest' | 'updateGuest', act: (valueId: number) => Promise<unknown>): void {
    const write = store[method].bind(store) as (...a: unknown[]) => Promise<{ valueId: number }>;
    vi.spyOn(store, method).mockImplementationOnce((async (...args: unknown[]) => {
        const entry = await write(...args);
        await act(entry.valueId);
        return entry;
    }) as never);
}

describe('saveGuest', () => {
    it('creates a guest', async () => {
        const store = makeStore(raw('guest-a'));
        const result = await saveGuest(store, guest('guest-b'), null);
        expect(result).toEqual({ state: 'saved', valueId: 2 });
        expect(await names(store)).toEqual(['guest-a', 'guest-b']);
    });

    it('updates an unchanged guest and keeps its own name', async () => {
        const store = makeStore(raw('guest-a'));
        const result = await saveGuest(store, guest('guest-a', { comment: 'new' }), await open(store));
        expect(result).toEqual({ state: 'saved', valueId: 1 });
        expect((await open(store)).guest!.comment).toBe('new');
    });

    it('saves nothing when the guest was changed meanwhile', async () => {
        const store = makeStore(raw('guest-a'));
        const opened = await open(store);
        await store.updateGuest(1, guest('guest-a', { comment: 'theirs' }));
        expect(await saveGuest(store, guest('guest-a', { comment: 'mine' }), opened)).toEqual({ state: 'changed' });
        expect((await open(store)).guest!.comment).toBe('theirs');
    });

    it('saves nothing when the guest was deleted meanwhile', async () => {
        const store = makeStore(raw('guest-a'));
        const opened = await open(store);
        await store.deleteGuest(1);
        expect(await saveGuest(store, guest('guest-a'), opened)).toEqual({ state: 'deleted' });
        expect(await names(store)).toEqual([]);
    });

    it.each([raw('Guest-B '), JSON.stringify({ username: 'guest-b' })])('refuses a taken name before saving (%#)', async (other) => {
        const store = makeStore(raw('guest-a'), other);
        const create = vi.spyOn(store, 'createGuest');
        const update = vi.spyOn(store, 'updateGuest');
        const taken = { state: 'taken', name: JSON.parse(other).username.trim() };
        expect(await saveGuest(store, guest('guest-b'), null)).toEqual(taken);
        expect(await saveGuest(store, guest('guest-b'), await open(store))).toEqual(taken);
        expect(create).not.toHaveBeenCalled();
        expect(update).not.toHaveBeenCalled();
    });

    it('deletes the new guest again when somebody saved the same name meanwhile', async () => {
        const store = makeStore();
        afterWrite(store, 'createGuest', () => store.createGuest(guest('GUEST-b')));
        expect(await saveGuest(store, guest('guest-b'), null)).toEqual({ state: 'taken', name: 'GUEST-b' });
        expect(await names(store)).toEqual(['GUEST-b']);
    });

    it('gives an edited guest its previous text back when somebody saved the same name meanwhile', async () => {
        const store = makeStore(raw('guest-a', { note: 'an unknown field stays' }));
        const opened = await open(store);
        afterWrite(store, 'updateGuest', () => store.createGuest(guest('guest-b')));
        expect(await saveGuest(store, guest('guest-b'), opened)).toEqual({ state: 'taken', name: 'guest-b' });
        expect((await open(store)).raw).toBe(opened.raw);
    });

    it('two people creating the same name at once never leave two guests', async () => {
        const store = makeStore();
        const results = await Promise.all([saveGuest(store, guest('guest-b'), null), saveGuest(store, guest('guest-b'), null)]);
        expect((await names(store)).length).toBeLessThanOrEqual(1);
        expect(results.some((r) => r.state === 'taken')).toBe(true);
    });

    it('undoes the save and fails when the second check cannot read', async () => {
        const store = makeStore();
        const list = store.listGuests.bind(store);
        vi.spyOn(store, 'listGuests').mockImplementationOnce(list).mockRejectedValueOnce(new Error('offline'));
        await expect(saveGuest(store, guest('guest-b'), null)).rejects.toThrow('offline');
        expect(await names(store)).toEqual([]);
    });

    it.each(['namesake', 'unreadable'])('says so when undoing fails (%s)', async (why) => {
        const store = makeStore();
        const list = store.listGuests.bind(store);
        if (why === 'namesake') afterWrite(store, 'createGuest', () => store.createGuest(guest('guest-b')));
        else vi.spyOn(store, 'listGuests').mockImplementationOnce(list).mockRejectedValueOnce(new Error('offline'));
        vi.spyOn(store, 'deleteGuest').mockRejectedValue(new Error('offline'));
        expect(await saveGuest(store, guest('guest-b'), null)).toEqual({ state: 'undoFailed', name: 'guest-b' });
    });

    it('never overwrites what somebody else did to the own record before the second check', async () => {
        const store = makeStore(raw('guest-a'));
        const opened = await open(store);
        afterWrite(store, 'updateGuest', async () => {
            await store.createGuest(guest('guest-b'));
            await store.updateGuest(1, guest('guest-c'));
        });
        expect(await saveGuest(store, guest('guest-b'), opened)).toEqual({ state: 'changed' });
        expect(await names(store)).toEqual(['guest-c', 'guest-b']);

        const second = makeStore();
        afterWrite(second, 'createGuest', (id) => second.deleteGuest(id));
        expect(await saveGuest(second, guest('guest-b'), null)).toEqual({ state: 'deleted' });
    });
});
