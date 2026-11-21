import { describe, expect, it } from 'vitest';
import { appState, navFor, routeView, type AppStateInputs } from '@/app/app-state';

const base: AppStateInputs = { loading: false, anonymous: false, ctFailed: false, settings: 'ok', role: 'admin', operator: false };

describe('appState', () => {
    const rows: [string, Partial<AppStateInputs>, string][] = [
        ['loading beats everything', { loading: true, anonymous: true, ctFailed: true }, 'loading'],
        ['anonymous', { anonymous: true, ctFailed: true }, 'anonymous'],
        ['ct failed', { ctFailed: true, settings: 'newer' }, 'ct-error'],
        ['newer', { settings: 'newer' }, 'newer-schema'],
        ['duplicates', { settings: 'duplicates' }, 'duplicates'],
        ['settings missing', { settings: 'missing' }, 'setup-needed'],
        ['settings not read', { settings: null }, 'setup-needed'],
        ['settings invalid', { settings: 'invalid' }, 'setup-needed'],
        ['legacy settings + admin rights', { settings: 'legacy', role: 'admin' }, 'setup-needed'],
        ['role none', { role: 'none' }, 'no-access'],
        ['admin', { role: 'admin' }, 'admin'],
        ['manager', { role: 'manager' }, 'manager'],
    ];
    it.each(rows)('%s', (_n, over, expected) => {
        expect(appState({ ...base, ...over })).toBe(expected);
    });
});

describe('navFor', () => {
    it('by role', () => {
        expect(navFor('admin')).toEqual(['/guests', '/settings', '/about']);
        expect(navFor('manager')).toEqual(['/guests', '/about']);
        expect(navFor('setup-needed')).toEqual([]);
    });
});

describe('routeView', () => {
    it('admin routes need admin', () => {
        expect(routeView('manager', '/settings', 'admin')).toBe('missing-rights');
        expect(routeView('admin', '/settings', 'admin')).toBe('page');
        expect(routeView('manager', '/guests')).toBe('page');
    });
    it('operator routes need the operator', () => {
        expect(routeView('admin', '/settings/setup', 'operator', false)).toBe('missing-rights');
        expect(routeView('admin', '/settings/setup', 'operator', true)).toBe('page');
    });
    it('setup-needed: page for the operator, state for others', () => {
        expect(routeView('setup-needed', '/guests', undefined, true)).toBe('page');
        expect(routeView('setup-needed', '/guests', undefined, false)).toBe('state');
    });
    it('other states are state pages', () => {
        expect(routeView('no-access', '/guests')).toBe('state');
        expect(routeView('loading', '/guests')).toBe('state');
    });
});
