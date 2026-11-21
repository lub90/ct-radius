import type { GuestUser } from '@/model/schemas';
import { guestStatus } from './status';

/** Running (active, or permanent and started) first, then upcoming, then expired. */
function rank(g: GuestUser, now: Date): number {
    const s = guestStatus(g, now);
    if (s.kind === 'active' || (s.kind === 'permanent' && s.started)) return 0;
    return s.kind === 'expired' ? 2 : 1;
}

/** Sorted by status rank, then by end (permanent last), then username. Does not change the input. */
export function sortGuests<T extends { guest: GuestUser }>(entries: T[], now: Date): T[] {
    const end = (g: GuestUser): number => g.valid.to?.getTime() ?? Infinity;
    return [...entries].sort((a, b) => {
        const byRank = rank(a.guest, now) - rank(b.guest, now);
        if (byRank !== 0) return byRank;
        const ea = end(a.guest);
        const eb = end(b.guest);
        if (ea !== eb) return ea < eb ? -1 : 1;
        return a.guest.username.localeCompare(b.guest.username);
    });
}
