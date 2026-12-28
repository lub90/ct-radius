import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { useI18n } from 'vue-i18n';
import { prefixMessage, usernameMessage } from '@/guests/guestRules';
import { createAppI18n } from '@/i18n';

function translate(language: 'de' | 'en') {
    let t!: (key: string, params?: Record<string, string>) => string;
    mount({ setup: () => ((t = useI18n().t as typeof t), () => null) }, { global: { plugins: [createAppI18n(language)] } });
    return (username: string) => {
        const m = usernameMessage(username, { space: t('guestForm.space'), invisible: t('username.invisible') });
        return m && t(m.key, m.params);
    };
}

describe('usernameMessage', () => {
    it.each([
        ['a b', 'Diese Zeichen funktionieren bei der Anmeldung nicht: Leerzeichen'],
        ['a\u0001b\tc', 'Diese Zeichen funktionieren bei der Anmeldung nicht: unsichtbares Zeichen'],
        ['a "b\u0001#', 'Diese Zeichen funktionieren bei der Anmeldung nicht: Leerzeichen " unsichtbares Zeichen #'],
        ['jörg', null],
    ])('de: %j', (name, text) => expect(translate('de')(name)).toBe(text));

    it.each([
        ['a\u0001 b', 'These characters don’t work when logging in: invisible character space'],
        ['a..b', 'Two dots in a row or a dot at the end don’t work when logging in.'],
        ['a@b', 'An @ must be followed by a domain, for example "name@example.org". Otherwise the login doesn’t work.'],
    ])('en: %j', (name, text) => expect(translate('en')(name)).toBe(text));

    it('a prefix may end with a dot, as the name goes on after it', () => {
        expect(prefixMessage('gast.', { space: 's', invisible: 'i' })).toBeNull();
        expect(prefixMessage('gast..', { space: 's', invisible: 'i' })).toMatchObject({ key: 'username.dots' });
    });
});
