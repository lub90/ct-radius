import type { GuestUser, Settings } from '@/model/schemas';

type Locale = 'de' | 'en';
type Translate = (key: string, params?: object) => string;

export interface SlipContent {
    heading: string;
    subline?: string;
    ssid: string;
    username: string;
    password: string;
    validity: string;
    infoText?: string;
    note?: string;
}

/** Labels of the shared text; the German ones are the default. */
export interface ShareLabels {
    network: string;
    username: string;
    password: string;
    valid: string;
    note: string;
}

export const DEFAULT_SHARE_LABELS: ShareLabels = {
    network: 'Netzwerk',
    username: 'Benutzername',
    password: 'Passwort',
    valid: 'Gültig',
    note: 'Notiz',
};

const INTL_LOCALE: Record<Locale, string> = { de: 'de-DE', en: 'en-GB' };

/** The slip always shows the year: "16.11.2026, 08:00". */
function whenWithYear(d: Date, locale: Locale): string {
    const date = new Intl.DateTimeFormat(INTL_LOCALE[locale], { day: '2-digit', month: '2-digit', year: 'numeric' }).format(d);
    const time = new Intl.DateTimeFormat(INTL_LOCALE[locale], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);
    return `${date}, ${time}`;
}

const filled = (s: string | undefined): string | undefined => (s && s.trim() !== '' ? s.trim() : undefined);

export function slipContent(
    g: GuestUser,
    s: Settings,
    o: { withNote: boolean; now: Date; locale: Locale; t: Translate },
): SlipContent {
    const { from, to } = g.valid;
    const validity =
        to === null
            ? o.t('slip.validPermanent', { from: whenWithYear(from, o.locale) })
            : o.t('slip.validRange', { from: whenWithYear(from, o.locale), to: whenWithYear(to, o.locale) });
    const note = o.withNote ? filled(g.comment) : undefined;
    return {
        heading: filled(s.slip.heading) ?? o.t('slip.defaultHeading'),
        subline: filled(s.slip.subline),
        ssid: s.guestSSID,
        username: g.username,
        password: g.password,
        validity,
        infoText: filled(s.slip.infoText),
        note,
    };
}

/** WhatsApp style: bold heading only. Missing optional parts leave out their lines, never a double blank line. */
export function shareText(c: SlipContent, l: ShareLabels = DEFAULT_SHARE_LABELS): string {
    const blocks: string[][] = [
        [`*${c.heading}*`, ...(c.subline ? [c.subline] : [])],
        [`${l.network}: ${c.ssid}`, `${l.username}: ${c.username}`, `${l.password}: ${c.password}`, `${l.valid}: ${c.validity}`],
        [...(c.infoText ? [c.infoText] : []), ...(c.note ? [`${l.note}: ${c.note}`] : [])],
    ];
    return blocks
        .filter((b) => b.length > 0)
        .map((b) => b.join('\n'))
        .join('\n\n');
}
