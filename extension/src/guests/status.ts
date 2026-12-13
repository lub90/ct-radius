import type { GuestUser } from '@/model/schemas';

export type GuestFilter = 'valid' | 'current' | 'expired' | 'permanent' | 'all';
export type GuestStatus =
    | { kind: 'active'; to: Date } // from <= now < to
    | { kind: 'upcoming'; from: Date; to: Date | null }
    | { kind: 'expired'; to: Date }
    | { kind: 'permanent'; from: Date; started: boolean };

type Locale = 'de' | 'en';
type Translate = (key: string, params?: object) => string;

const INTL_LOCALE: Record<Locale, string> = { de: 'de-DE', en: 'en-GB' };

export function guestStatus(g: GuestUser, now: Date): GuestStatus {
    const { from, to } = g.valid;
    if (to === null) return { kind: 'permanent', from, started: from <= now };
    if (to <= now) return { kind: 'expired', to };
    if (now < from) return { kind: 'upcoming', from, to };
    return { kind: 'active', to };
}

function formatDate(d: Date, now: Date, locale: Locale): string {
    const withYear = d.getFullYear() !== now.getFullYear();
    return new Intl.DateTimeFormat(INTL_LOCALE[locale], {
        day: '2-digit',
        month: '2-digit',
        ...(withYear ? { year: 'numeric' } : {}),
    }).format(d);
}

/** Date and 24h time, e.g. "18.11., 22:00"; the year only appears when it differs from `now`'s year. */
export function formatWhen(d: Date, now: Date, locale: Locale): string {
    const time = new Intl.DateTimeFormat(INTL_LOCALE[locale], {
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
    }).format(d);
    return `${formatDate(d, now, locale)}, ${time}`;
}

export function statusLabel(s: GuestStatus, now: Date, t: Translate, locale: Locale): string {
    switch (s.kind) {
        case 'active':
            return t('status.active', { to: formatWhen(s.to, now, locale) });
        case 'upcoming':
            return s.to
                ? t('status.upcoming', { from: formatWhen(s.from, now, locale), to: formatWhen(s.to, now, locale) })
                : t('status.upcomingOpen', { from: formatWhen(s.from, now, locale) });
        case 'expired':
            return t('status.expired', { to: formatWhen(s.to, now, locale) });
        case 'permanent':
            return s.started
                ? t('status.permanentSince', { date: formatDate(s.from, now, locale) })
                : t('status.permanentFrom', { from: formatWhen(s.from, now, locale) });
    }
}

export function matchesFilter(g: GuestUser, f: GuestFilter, now: Date): boolean {
    const s = guestStatus(g, now);
    switch (f) {
        case 'all':
            return true;
        case 'expired':
            return s.kind === 'expired';
        case 'permanent':
            return s.kind === 'permanent';
        case 'valid':
            return s.kind !== 'expired';
        case 'current':
            return s.kind === 'active' || (s.kind === 'permanent' && s.started);
    }
}
