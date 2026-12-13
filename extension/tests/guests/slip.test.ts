import { describe, expect, it } from 'vitest';
import { createAppI18n } from '@/i18n';
import { shareText, slipContent } from '@/guests/slip';
import { SettingsSchema, type GuestUser } from '@/model/schemas';

const i18n = createAppI18n('de');
const t = (k: string, p?: object) => i18n.global.t(k, (p ?? {}) as Record<string, unknown>) as string;
const NOW = new Date('2026-11-21T10:00:00+01:00');
const settings = (slip = {}) =>
    SettingsSchema.parse({
        schema: 1, revision: 0, allowedVlans: [], defaultVlan: 1, vlanRequired: false, passwordLength: 8, usernameLength: 6,
        usernamePrefix: 'g', guestSSID: 'Gemeinde-WLAN', slip,
    });
const guest = (extra: object = {}, to: string | null = '2026-11-18T22:00:00+01:00'): GuestUser =>
    ({ username: 'gast-k7m2p', password: 'Hx4q-9mTr', valid: { from: new Date('2026-11-16T08:00:00+01:00'), to: to ? new Date(to) : null }, ...extra }) as GuestUser;
const o = (withNote: boolean) => ({ withNote, now: NOW, locale: 'de' as const, t });

describe('slipContent', () => {
    it('defaults the heading and always includes the year', () => {
        const c = slipContent(guest(), settings(), o(false));
        expect(c.heading).toBe('WLAN-Zugang für Gäste');
        expect(c.validity).toBe('16.11.2026, 08:00 bis 18.11.2026, 22:00');
        expect(c.ssid).toBe('Gemeinde-WLAN');
    });
    it('permanent guests are unlimited', () => {
        expect(slipContent(guest({}, null), settings(), o(false)).validity).toBe('unbegrenzt (ab 16.11.2026, 08:00)');
    });
    it('infoText only when not blank; note only with withNote', () => {
        expect(slipContent(guest(), settings({ infoText: '  ' }), o(false)).infoText).toBeUndefined();
        expect(slipContent(guest(), settings({ infoText: 'Hilfe' }), o(false)).infoText).toBe('Hilfe');
        expect(slipContent(guest({ comment: 'Band' }), settings(), o(false)).note).toBeUndefined();
        expect(slipContent(guest({ comment: 'Band' }), settings(), o(true)).note).toBe('Band');
    });
});

describe('shareText', () => {
    it('full layout', () => {
        const c = slipContent(guest({ comment: 'Band' }), settings({ heading: 'Hallo', subline: 'Gemeinde', infoText: 'Hilfe' }), o(true));
        expect(shareText(c)).toBe(
            '*Hallo*\nGemeinde\n\nNetzwerk: Gemeinde-WLAN\nBenutzername: gast-k7m2p\nPasswort: Hx4q-9mTr\nGültig: 16.11.2026, 08:00 bis 18.11.2026, 22:00\n\nHilfe\nNotiz: Band',
        );
    });
    it('minimal layout has no empty blocks', () => {
        expect(shareText(slipContent(guest(), settings(), o(false)))).toBe(
            '*WLAN-Zugang für Gäste*\n\nNetzwerk: Gemeinde-WLAN\nBenutzername: gast-k7m2p\nPasswort: Hx4q-9mTr\nGültig: 16.11.2026, 08:00 bis 18.11.2026, 22:00',
        );
    });
});
