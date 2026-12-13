import { describe, expect, it } from 'vitest';
import { sortGuests } from '@/guests/order';
import type { GuestUser } from '@/model/schemas';

const now = new Date('2026-11-16T10:00:00+01:00');
const e = (username: string, from: string, to: string | null) => ({
    guest: { username, valid: { from: new Date(from), to: to === null ? null : new Date(to) } } as unknown as GuestUser,
});

describe('sortGuests', () => {
    it('running, upcoming, expired; by end (permanent last), then username', () => {
        const list = [
            e('expired', '2026-01-01T00:00:00+01:00', '2026-02-01T00:00:00+01:00'),
            e('upcoming', '2026-12-01T00:00:00+01:00', '2026-12-02T00:00:00+01:00'),
            e('perm', '2026-01-01T00:00:00+01:00', null),
            e('b-late', '2026-11-01T00:00:00+01:00', '2026-11-30T00:00:00+01:00'),
            e('a-late', '2026-11-01T00:00:00+01:00', '2026-11-30T00:00:00+01:00'),
            e('soon', '2026-11-01T00:00:00+01:00', '2026-11-17T00:00:00+01:00'),
        ];
        expect(sortGuests(list, now).map((x) => x.guest.username)).toEqual(['soon', 'a-late', 'b-late', 'perm', 'upcoming', 'expired']);
    });
    it('does not change the input', () => {
        const list = [e('b', '2026-11-01T00:00:00+01:00', '2026-11-30T00:00:00+01:00'), e('a', '2026-11-01T00:00:00+01:00', '2026-11-20T00:00:00+01:00')];
        sortGuests(list, now);
        expect(list[0]!.guest.username).toBe('b');
    });
});
