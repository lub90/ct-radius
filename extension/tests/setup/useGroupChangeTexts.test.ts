import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { createAppI18n } from '@/i18n';
import { AccessChangedError, GroupChangeError, InvalidTargetError, type GroupChangeStep } from '@/setup/group-change';
import { GroupWithoutRolesError } from '@/setup/provision/groups';
import { RevokedMoreError } from '@/setup/repair';
import { isStale, useGroupChangeTexts } from '@/setup/useGroupChangeTexts';
import { ConflictError } from '@/store/repository';

function texts(language: 'de' | 'en' = 'de') {
    let out!: ReturnType<typeof useGroupChangeTexts>;
    mount({ setup: () => ((out = useGroupChangeTexts()), () => null) }, { global: { plugins: [createAppI18n(language)] } });
    return out;
}
const plain = (text: string | null | undefined) => (text ?? '').replace(/[\u2068\u2069]/g, '');
const at = (step: GroupChangeStep, cause: unknown = new Error('network')) => new GroupChangeError(step, cause, {});

describe('useGroupChangeTexts', () => {
    it.each([
        ['an error before the change', new Error('x'), 'Die Gruppe wurde nicht geändert.'],
        ['prepare', at('prepare'), 'Die Gruppe wurde nicht geändert.'],
        ['group', at('group'), 'Die Gruppe wurde nicht geändert.'],
        ['grant', at('grant'), 'Die neue Gruppe hat vielleicht schon einen Teil der Rechte'],
        ['save', at('save'), 'Die neue Gruppe hat vielleicht schon einen Teil der Rechte'],
        ['revoke', at('revoke'), 'Der alten Gruppe „Alt“ konnten die Rechte noch nicht entzogen werden.'],
        ['more revoked, restored', at('revoke', new RevokedMoreError(1, [2, 3], true)), '(IDs 2, 3); das wurde wieder vergeben.'],
        ['more revoked, lost', at('revoke', new RevokedMoreError(1, [2, 3], false)), '(IDs 2, 3), und das ließ sich nicht wieder vergeben.'],
        ['the same group', at('prepare', new InvalidTargetError('same')), 'Das ist schon die Gruppe der Admins.'],
        ['the other role’s group', at('prepare', new InvalidTargetError('other')), 'Das ist die Gruppe der WLAN-Verwalter.'],
        ['a group without roles', at('group', new GroupWithoutRolesError(3)), 'Diese Gruppe hat keine Rolle'],
        ['access changed before', at('prepare', new AccessChangedError()), 'Jemand hat den Zugriff inzwischen geändert. Lade die Seite neu.'],
        ['access changed at the save', at('save', new ConflictError('x')), 'Die neue Gruppe hat vielleicht schon Rechte, eingetragen ist sie nicht.'],
    ])('failure: %s', (_, error, expected) => {
        expect(plain(texts().failureText('admins', error, 'Alt'))).toContain(expected);
    });

    it('stale only when access isn’t what was shown', () => {
        expect([at('prepare', new AccessChangedError()), at('save', new ConflictError('x')), new ConflictError('x')].map(isStale)).toEqual([true, true, true]);
        expect([at('save'), at('revoke'), new Error('x')].map(isStale)).toEqual([false, false, false]);
    });

    it.each(['de', 'en'] as const)('%s: a question for a new group has no ID for it, and names old and other', (language) => {
        const q = texts(language).question('guestManagers', { target: { name: 'Neu' }, old: { id: 11, name: 'Alt' }, other: { id: 10, name: 'Chefs' } });
        expect(q.subject).toEqual({ name: 'Neu' });
        for (const part of ['Neu', 'Alt', '(ID 11)', 'Chefs', '(ID 10)']) expect(plain(q.text)).toContain(part);
    });

    it('nothing kept: no text', () => {
        expect(texts().keptText([], 'Alt')).toBeNull();
    });
});
