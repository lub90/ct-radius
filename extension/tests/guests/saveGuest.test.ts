import { CtForbiddenError, CtHttpError, CtRateLimitedError, MemoryKv, NotAuthenticatedError } from 'ct-utils';
import { describe, expect, it, vi } from 'vitest';
import { saveGuest } from '@/guests/saveGuest';
import { GuestUserSchema } from '@/model/schemas';
import { RadiusStore } from '@/store/repository';

const raw = (username: string, extra: object = {}) =>
    JSON.stringify({ username, password: 'abcdefg1!', valid: { from: '2026-11-01T09:00:00.000Z', to: '2026-12-01T09:00:00.000Z' }, ...extra });
const guest = (username: string, extra: object = {}) => GuestUserSchema.parse(JSON.parse(raw(username, extra)));
const memory = (...values: string[]) => new MemoryKv({ settings: [], access: [], guests: values });
const makeStore = (...values: string[]) => new RadiusStore(memory(...values));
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

    it('finds a faulty namesake in the second check, too', async () => {
        const kv = memory(raw('guest-a'));
        const store = new RadiusStore(kv);
        afterWrite(store, 'updateGuest', () => kv.create('guests', JSON.stringify({ username: 'GUEST-b' })));
        expect(await saveGuest(store, guest('guest-b'), await open(store))).toEqual({ state: 'taken', name: 'GUEST-b' });
        expect((await store.listGuests()).map((e) => e.raw)).toEqual([raw('guest-a'), JSON.stringify({ username: 'GUEST-b' })]);
    });

    it('undoes only the own save when two namesakes appear', async () => {
        const store = makeStore();
        afterWrite(store, 'createGuest', async () => {
            await store.createGuest(guest('guest-b', { comment: '1' }));
            await store.createGuest(guest('guest-b', { comment: '2' }));
        });
        expect((await saveGuest(store, guest('guest-b'), null)).state).toBe('taken');
        expect((await store.listGuests()).map((e) => e.guest!.comment)).toEqual(['1', '2']);
    });

    /** Both saves write before either checks again. */
    function meetAfterWrite(store: RadiusStore, method: 'createGuest' | 'updateGuest'): void {
        const write = store[method].bind(store) as (...a: unknown[]) => Promise<unknown>;
        let waiting = 0;
        let open!: () => void;
        const both = new Promise<void>((r) => (open = r));
        vi.spyOn(store, method).mockImplementation((async (...args: unknown[]) => {
            const entry = await write(...args);
            if (++waiting === 2) open();
            await both;
            return entry;
        }) as never);
    }

    it('two people creating the same name at once both get undone', async () => {
        const store = makeStore();
        meetAfterWrite(store, 'createGuest');
        const results = await Promise.all([saveGuest(store, guest('guest-b'), null), saveGuest(store, guest('guest-b'), null)]);
        expect(results.map((r) => r.state)).toEqual(['taken', 'taken']);
        expect(await names(store)).toEqual([]);
    });

    it('two people renaming to the same name at once both get undone', async () => {
        const store = makeStore(raw('guest-a'), raw('guest-c'));
        const [a, c] = [await open(store, 1), await open(store, 2)];
        meetAfterWrite(store, 'updateGuest');
        const results = await Promise.all([saveGuest(store, guest('guest-b'), a), saveGuest(store, guest('guest-b'), c)]);
        expect(results.map((r) => r.state)).toEqual(['taken', 'taken']);
        expect((await store.listGuests()).map((e) => e.raw)).toEqual([a.raw, c.raw]);
    });

    describe.each(['create', 'edit'])('%s: when ChurchTools fails', (kind) => {
        const prepare = async () => {
            const store = makeStore(raw('guest-a'));
            return { store, opened: kind === 'edit' ? await open(store) : null, method: kind === 'edit' ? 'updateGuest' as const : 'createGuest' as const };
        };
        /** Lets the reads after the first one fail `times` times. */
        const failReads = (store: RadiusStore, times: number) => {
            const list = store.listGuests.bind(store);
            const spy = vi.spyOn(store, 'listGuests').mockImplementationOnce(list);
            for (let i = 0; i < times; i++) spy.mockRejectedValueOnce(new Error('offline'));
        };

        it('reads once more after a failed second check', async () => {
            const { store, opened } = await prepare();
            failReads(store, 1);
            expect((await saveGuest(store, guest('guest-b'), opened)).state).toBe('saved');
        });

        it('undoes nothing blindly: an unreadable list is reported as unverified', async () => {
            const { store, opened, method } = await prepare();
            failReads(store, 2);
            afterWrite(store, method, (id) => store.updateGuest(id, guest('guest-b', { comment: 'theirs' })));
            const undo = [vi.spyOn(store, 'restoreGuest'), vi.spyOn(store, 'deleteGuest')];
            expect(await saveGuest(store, guest('guest-b'), opened)).toEqual({ state: 'unverified', name: 'guest-b' });
            for (const u of undo) expect(u).not.toHaveBeenCalled();
            expect((await store.listGuests()).at(-1)!.guest!.comment).toBe('theirs');
        });

        it('says so when undoing fails', async () => {
            const { store, opened, method } = await prepare();
            afterWrite(store, method, () => store.createGuest(guest('guest-b')));
            vi.spyOn(store, 'deleteGuest').mockRejectedValue(new Error('offline'));
            vi.spyOn(store, 'restoreGuest').mockRejectedValue(new Error('offline'));
            expect(await saveGuest(store, guest('guest-b'), opened)).toEqual({ state: 'undoFailed', name: 'guest-b' });
        });

        it.each([new CtHttpError(400), new CtHttpError(404), new CtForbiddenError(), new NotAuthenticatedError(), new CtRateLimitedError(60_000)])('rejects when ChurchTools refused the write (%o)', async (error) => {
            const { store, opened, method } = await prepare();
            vi.spyOn(store, method).mockRejectedValueOnce(error);
            failReads(store, 2); // also when the guests can't be read afterwards
            await expect(saveGuest(store, guest('guest-b'), opened)).rejects.toBe(error);
            vi.restoreAllMocks();
            expect(await names(store)).toEqual(['guest-a']);
        });

        it.each([new Error('timeout'), new CtHttpError(500)])('an unclear failure that is not stored (yet) is unverified: %o', async (error) => {
            const { store, opened, method } = await prepare();
            vi.spyOn(store, method).mockRejectedValueOnce(error);
            expect(await saveGuest(store, guest('guest-b'), opened)).toEqual({ state: 'unverified', name: 'guest-b' });
        });

        it('a lost answer, and somebody changed the guest before the check: unverified', async () => {
            const { store, opened, method } = await prepare();
            afterWrite(store, method, async (id) => {
                await store.updateGuest(id, guest('guest-b', { comment: 'theirs' }));
                throw new Error('timeout');
            });
            expect(await saveGuest(store, guest('guest-b'), opened)).toEqual({ state: 'unverified', name: 'guest-b' });
            expect((await store.listGuests()).at(-1)!.guest!.comment).toBe('theirs');
        });

        describe('undoing', () => {
            /** A namesake appears after the save; the undo's request runs `act` (with the real undo) and then fails. */
            async function undoing(act: (undo: () => Promise<unknown>, store: RadiusStore, id: number, namesake: number) => Promise<unknown>, error: Error = new Error('timeout')) {
                const { store, opened, method } = await prepare();
                let ids: [number, number] = [0, 0];
                afterWrite(store, method, async (id) => (ids = [id, (await store.createGuest(guest('GUEST-b'))).valueId]));
                const undo = opened ? 'restoreGuest' as const : 'deleteGuest' as const;
                const real = store[undo].bind(store) as (...a: unknown[]) => Promise<unknown>;
                vi.spyOn(store, undo).mockImplementationOnce((async (...a: unknown[]) => {
                    await act(() => real(...a), store, ...ids);
                    throw error;
                }) as never);
                return { store, opened, id: () => ids[0], result: await saveGuest(store, guest('guest-b'), opened) };
            }

            it('worked although its answer got lost: taken', async () => {
                const { store, result } = await undoing((undo) => undo());
                expect(result).toEqual({ state: 'taken', name: 'GUEST-b' });
                expect(await names(store)).toEqual(['guest-a', 'GUEST-b']);
            });

            it('refused, but the namesake is gone by now: the save stands', async () => {
                const { id, result } = await undoing((_undo, store, _id, namesake) => store.deleteGuest(namesake), new CtHttpError(400));
                expect(result).toEqual({ state: 'saved', valueId: id() });
            });

            it('timed out, and the namesake is gone by now: unverified, since the undo may still arrive', async () => {
                const { result } = await undoing((_undo, store, _id, namesake) => store.deleteGuest(namesake));
                expect(result).toEqual({ state: 'unverified', name: 'guest-b' });
            });

            it('failed, and somebody else changed the guest: says so', async () => {
                const { result } = await undoing((_undo, store, own) => store.updateGuest(own, guest('guest-c')));
                expect(result).toEqual({ state: 'changedAfterSave' });
            });

            it('failed, and the guests can’t be read: unverified', async () => {
                const { result } = await undoing(async (_undo, store) => vi.spyOn(store, 'listGuests').mockRejectedValueOnce(new Error('offline')));
                expect(result).toEqual({ state: 'unverified', name: 'guest-b' });
            });
        });

        it.each([false, true])('checks a write whose answer got lost (namesake: %s)', async (namesake) => {
            const { store, opened, method } = await prepare();
            afterWrite(store, method, async () => {
                if (namesake) await store.createGuest(guest('GUEST-b'));
                throw new Error('timeout');
            });
            const result = await saveGuest(store, guest('guest-b'), opened);
            if (namesake) {
                expect(result).toEqual({ state: 'taken', name: 'GUEST-b' });
                expect(await names(store)).toEqual(['guest-a', 'GUEST-b']);
            } else {
                expect(result).toEqual({ state: 'saved', valueId: opened ? 1 : 2 });
            }
        });

        it.each(['changed', 'deleted'])('never touches the own record when somebody else %s it after the save', async (what) => {
            const { store, opened, method } = await prepare();
            afterWrite(store, method, async (id) => {
                await store.createGuest(guest('guest-b'));
                if (what === 'changed') await store.updateGuest(id, guest('guest-c'));
                else await store.deleteGuest(id);
            });
            const saving = saveGuest(store, guest('guest-b'), opened);
            const restored = vi.spyOn(store, 'restoreGuest');
            expect(await saving).toEqual({ state: 'changedAfterSave' });
            expect(restored).not.toHaveBeenCalled();
            expect((await names(store)).sort()).toEqual(
                [...(opened ? [] : ['guest-a']), 'guest-b', ...(what === 'changed' ? ['guest-c'] : [])],
            );
        });
    });

    it('keeps the save when the previous name is used by somebody else by now', async () => {
        const store = makeStore(raw('guest-a'));
        const opened = await open(store);
        afterWrite(store, 'updateGuest', async () => {
            await store.createGuest(guest('guest-b'));
            await store.createGuest(guest('Guest-a'));
        });
        expect(await saveGuest(store, guest('guest-b'), opened)).toEqual({ state: 'undoFailed', name: 'guest-b' });
        expect(await names(store)).toEqual(['guest-b', 'guest-b', 'Guest-a']);
    });

    it('an edit that keeps its name can’t be undone when somebody else creates a namesake', async () => {
        const store = makeStore(raw('guest-a'));
        const opened = await open(store);
        const restore = vi.spyOn(store, 'restoreGuest');
        afterWrite(store, 'updateGuest', () => store.createGuest(guest('guest-a', { comment: 'theirs' })));
        expect(await saveGuest(store, guest('guest-a', { comment: 'mine' }), opened)).toEqual({ state: 'undoFailed', name: 'guest-a' });
        expect(restore).not.toHaveBeenCalled();
    });

    it('takes a text ChurchTools gives back with other whitespace and escapes for the same', async () => {
        const kv = memory(raw('guest-a'));
        const store = new RadiusStore(kv);
        const values = kv.values.bind(kv);
        const opened = await open(store);
        vi.spyOn(kv, 'values').mockImplementation(async (c) =>
            (await values(c)).map((v) => ({ ...v, value: JSON.stringify(JSON.parse(v.value), null, 2).replace('ü', '\\u00fc') })));
        expect((await saveGuest(store, guest('guest-a', { comment: 'für "alle"\nhier' }), opened)).state).toBe('saved');
    });
});
