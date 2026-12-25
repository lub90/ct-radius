/**
 * Saving a guest (docs/superpowers/specs/2026-12-25-guest-saving-design.md): compares the guest with the state the form
 * was opened with, and never leaves two guests with one username. ChurchTools has no conditional write, so the name is
 * checked before and right after the write, and a save that clashes is undone.
 */
import { CtForbiddenError, CtHttpError, CtRateLimitedError, NotAuthenticatedError } from 'ct-utils';
import type { GuestUser } from '@/model/schemas';
import type { GuestEntry, RadiusStore } from '@/store/repository';
import { storedUsername, takenUsername } from './guestRules';

/** The guest as the form read it. */
export type OpenedGuest = Pick<GuestEntry, 'valueId' | 'raw'>;

export type SaveGuestResult =
    | { state: 'saved'; valueId: number }
    /** Another guest (`name` as stored) has the username; nothing of this save is left. */
    | { state: 'taken'; name: string }
    /** Somebody else changed or deleted the guest before this save; their state stays, nothing was saved. */
    | { state: 'changed' }
    | { state: 'deleted' }
    /** The save went through, then somebody else changed or deleted the guest; their state stays. */
    | { state: 'changedAfterSave' }
    /** The save is stored but could not be undone: `name` exists twice. */
    | { state: 'undoFailed'; name: string }
    /** The save could not be checked: it may be stored (or still arrive), and `name` may exist twice. */
    | { state: 'unverified'; name: string };

type Store = Pick<RadiusStore, 'listGuests' | 'createGuest' | 'updateGuest' | 'deleteGuest' | 'restoreGuest' | 'guestText'>;

/** Same JSON, whatever the whitespace and escapes: ChurchTools may give a text back written differently. */
function sameText(a: string, b: string): boolean {
    if (a === b) return true;
    try {
        return JSON.stringify(JSON.parse(a)) === JSON.stringify(JSON.parse(b));
    } catch {
        return false;
    }
}

/** The guest `own` as it is stored now, compared with the text it should have. */
function ownState(entries: readonly GuestEntry[], own: OpenedGuest): 'same' | 'changed' | 'deleted' {
    const now = entries.find((e) => e.valueId === own.valueId);
    if (!now) return 'deleted';
    return sameText(now.raw, own.raw) ? 'same' : 'changed';
}

/** ChurchTools answered that it did not store the write (4xx). After a timeout or a 5xx nobody knows. */
const refused = (e: unknown): boolean =>
    e instanceof CtForbiddenError || e instanceof NotAuthenticatedError || e instanceof CtRateLimitedError || (e instanceof CtHttpError && e.status >= 400 && e.status < 500);

/** Saves `guest`: a new one (`opened` null) or the one the form was opened with. Rejects when nothing was saved. */
export async function saveGuest(store: Store, guest: GuestUser, opened: OpenedGuest | null): Promise<SaveGuestResult> {
    const before = await store.listGuests();
    if (opened) {
        const state = ownState(before, opened);
        if (state !== 'same') return { state };
    }
    const taken = takenUsername(before, guest.username, opened?.valueId ?? null);
    if (taken !== null) return { state: 'taken', name: taken };

    let written: OpenedGuest | null = null;
    let writeError: unknown;
    try {
        written = opened ? await store.updateGuest(opened.valueId, guest) : await store.createGuest(guest);
    } catch (e) {
        writeError = e; // ChurchTools may have stored it all the same, e.g. when only the answer got lost
    }

    // One more try, then give up: undoing without having read could overwrite somebody else's change.
    let after: GuestEntry[];
    try {
        after = await store.listGuests().catch(() => store.listGuests());
    } catch {
        return { state: 'unverified', name: guest.username };
    }
    if (!written) {
        const sent = store.guestText(guest);
        const known = new Set(before.map((e) => e.valueId));
        const found = after.find((e) => (opened ? e.valueId === opened.valueId : !known.has(e.valueId)) && sameText(e.raw, sent));
        if (!found) {
            if (refused(writeError)) throw writeError;
            return { state: 'unverified', name: guest.username }; // it may still arrive, or somebody changed it already
        }
        written = found;
    }
    if (ownState(after, written) !== 'same') return { state: 'changedAfterSave' };
    const clash = takenUsername(after, guest.username, written.valueId);
    if (clash === null) return { state: 'saved', valueId: written.valueId };
    return undo(store, after, guest.username, clash, written, opened);
}

/** Takes the own save (`written`) back, right after `after` was read, where `clash` has the same name. */
async function undo(store: Store, after: readonly GuestEntry[], name: string, clash: string, written: OpenedGuest, opened: OpenedGuest | null): Promise<SaveGuestResult> {
    if (opened) {
        // The previous name was free since the save: somebody may use it by now
        const previous = storedUsername({ ...opened, guest: null });
        if (previous !== undefined && takenUsername(after, previous, written.valueId) !== null) return { state: 'undoFailed', name };
    }
    try {
        if (opened) await store.restoreGuest(written.valueId, opened.raw);
        else await store.deleteGuest(written.valueId);
        return { state: 'taken', name: clash };
    } catch (error) {
        // It may have worked all the same: see what is stored now
        return store.listGuests().then((now): SaveGuestResult => {
            if (ownState(now, opened ?? written) === (opened ? 'same' : 'deleted')) return { state: 'taken', name: clash };
            if (ownState(now, written) !== 'same') return { state: 'changedAfterSave' };
            if (takenUsername(now, name, written.valueId) !== null) return { state: 'undoFailed', name };
            // The namesake is gone. After a timeout the undo may still arrive, so only a refused one leaves the save for sure
            return refused(error) ? { state: 'saved', valueId: written.valueId } : { state: 'unverified', name };
        }, () => ({ state: 'unverified', name }));
    }
}
