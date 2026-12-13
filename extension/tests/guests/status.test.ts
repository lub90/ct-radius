import { describe, expect, it } from 'vitest';
import { createAppI18n } from '@/i18n';
import { formatWhen, guestStatus, matchesFilter, statusLabel } from '@/guests/status';
import type { GuestUser } from '@/model/schemas';

const now = new Date('2026-11-16T10:00:00+01:00');
const d = (iso: string) => new Date(iso);
const i18n = createAppI18n('de');
const t = (k: string, p?: object) => i18n.global.t(k, (p ?? {}) as Record<string, unknown>);

function guest(from: string, to: string | null): GuestUser {
    return { valid: { from: d(from), to: to === null ? null : d(to) } } as unknown as GuestUser;
}
const label = (g: GuestUser) => statusLabel(guestStatus(g, now), now, t, 'de');

describe('formatWhen', () => {
    it('omits the year in the current year', () => {
        expect(formatWhen(d('2026-11-18T22:00:00+01:00'), now, 'de')).toBe('18.11., 22:00');
    });
    it('shows the year for other years', () => {
        expect(formatWhen(d('2027-03-31T23:59:00+02:00'), now, 'de')).toBe('31.03.2027, 23:59');
        expect(formatWhen(d('2025-11-10T18:00:00+01:00'), now, 'de')).toBe('10.11.2025, 18:00');
    });
    it('formats English with 24h time', () => {
        expect(formatWhen(d('2026-11-18T22:00:00+01:00'), now, 'en')).toBe('18/11, 22:00');
        expect(formatWhen(d('2027-03-31T23:59:00+02:00'), now, 'en')).toBe('31/03/2027, 23:59');
    });
});

describe('guestStatus boundaries', () => {
    it('active from <= now < to', () => {
        expect(guestStatus(guest('2026-11-16T10:00:00+01:00', '2026-11-18T22:00:00+01:00'), now).kind).toBe('active');
        expect(guestStatus(guest('2026-11-01T10:00:00+01:00', '2026-11-16T10:00:00+01:00'), now).kind).toBe('expired');
        expect(guestStatus(guest('2026-11-16T10:00:01+01:00', '2026-11-18T22:00:00+01:00'), now).kind).toBe('upcoming');
    });
    it('permanent started flag', () => {
        expect(guestStatus(guest('2025-03-01T00:00:00+01:00', null), now)).toMatchObject({ kind: 'permanent', started: true });
        expect(guestStatus(guest('2026-12-20T09:00:00+01:00', null), now)).toMatchObject({ kind: 'permanent', started: false });
    });
});

describe('statusLabel (de)', () => {
    it('active', () => {
        expect(label(guest('2026-11-15T10:00:00+01:00', '2026-11-18T22:00:00+01:00'))).toBe('Aktiv bis 18.11., 22:00');
    });
    it('upcoming', () => {
        expect(label(guest('2026-12-20T09:00:00+01:00', '2027-01-05T17:00:00+01:00'))).toBe(
            'Ab 20.12., 09:00 · bis 05.01.2027, 17:00',
        );
    });
    it('expired', () => {
        expect(label(guest('2025-11-01T10:00:00+01:00', '2025-11-10T18:00:00+01:00'))).toBe('Abgelaufen am 10.11.2025, 18:00');
    });
    it('permanent', () => {
        expect(label(guest('2025-03-01T08:00:00+01:00', null))).toBe('Dauerzugang · seit 01.03.2025');
        expect(label(guest('2026-12-20T09:00:00+01:00', null))).toBe('Dauerzugang · ab 20.12., 09:00');
    });
    it('permanent since date omits the year in the current year', () => {
        expect(label(guest('2026-03-01T08:00:00+01:00', null))).toBe('Dauerzugang · seit 01.03.');
    });
});

describe('matchesFilter', () => {
    const started = guest('2025-03-01T08:00:00+01:00', null);
    const future = guest('2026-12-20T09:00:00+01:00', null);
    const expired = guest('2025-11-01T10:00:00+01:00', '2025-11-10T18:00:00+01:00');
    const active = guest('2026-11-15T10:00:00+01:00', '2026-11-18T22:00:00+01:00');
    const f = (g: GuestUser) =>
        (['valid', 'current', 'expired', 'permanent', 'all'] as const).filter((x) => matchesFilter(g, x, now));
    it('started permanent', () => expect(f(started)).toEqual(['valid', 'current', 'permanent', 'all']));
    it('future permanent', () => expect(f(future)).toEqual(['valid', 'permanent', 'all']));
    it('expired', () => expect(f(expired)).toEqual(['expired', 'all']));
    it('active', () => expect(f(active)).toEqual(['valid', 'current', 'all']));
});
