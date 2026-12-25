/**
 * Saving a guest (docs/superpowers/specs/2026-12-25-guest-saving-design.md): compares the guest with the state the form
 * was opened with, and never leaves two guests with one username. ChurchTools has no conditional write, so the name is
 * checked before and right after the write, and a save that clashes is undone.
 */
import type { GuestUser } from '@/model/schemas';
import type { GuestEntry, RadiusStore } from '@/store/repository';
import { takenUsername } from './guestRules';

/** The guest as the form read it. */
export type OpenedGuest = Pick<GuestEntry, 'valueId' | 'raw'>;

export type SaveGuestResult =
    | { state: 'saved'; valueId: number }
    /** Another guest (`name` as stored) has the username; nothing of this save is left. */
    | { state: 'taken'; name: string }
    /** Somebody else changed or deleted the guest; their state stays. */
    | { state: 'changed' }
    | { state: 'deleted' }
    /** The save is stored but could not be verified or undone: `name` may exist twice. */
    | { state: 'undoFailed'; name: string };

type Store = Pick<RadiusStore, 'listGuests' | 'createGuest' | 'updateGuest' | 'deleteGuest' | 'restoreGuest'>;

/** The guest `own` as it is stored now, compared with the text it should have. */
function ownState(entries: readonly GuestEntry[], own: OpenedGuest): 'same' | 'changed' | 'deleted' {
    const now = entries.find((e) => e.valueId === own.valueId);
    if (!now) return 'deleted';
    return now.raw === own.raw ? 'same' : 'changed';
}

/** Saves `guest`: a new one (`opened` null) or the one the form was opened with. Rejects when nothing was saved. */
export async function saveGuest(store: Store, guest: GuestUser, opened: OpenedGuest | null): Promise<SaveGuestResult> {
    const before = await store.listGuests();
    if (opened) {
        const state = ownState(before, opened);
        if (state !== 'same') return { state };
    }
    const taken = takenUsername(before, guest.username, opened?.valueId ?? null);
    if (taken !== null) return { state: 'taken', name: taken };

    const written = opened ? await store.updateGuest(opened.valueId, guest) : await store.createGuest(guest);
    const undo = async (): Promise<boolean> => {
        try {
            if (opened) await store.restoreGuest(opened.valueId, opened.raw);
            else await store.deleteGuest(written.valueId);
            return true;
        } catch {
            return false;
        }
    };

    let after: GuestEntry[];
    try {
        after = await store.listGuests();
    } catch (e) {
        if (await undo()) throw e;
        return { state: 'undoFailed', name: guest.username };
    }
    const state = ownState(after, written);
    if (state !== 'same') return { state };
    const clash = takenUsername(after, guest.username, written.valueId);
    if (clash === null) return { state: 'saved', valueId: written.valueId };
    return (await undo()) ? { state: 'taken', name: clash } : { state: 'undoFailed', name: guest.username };
}
