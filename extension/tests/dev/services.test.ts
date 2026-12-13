import { describe, expect, it } from 'vitest';
import { createAppState } from '@/app/useAppState';
import { demoGuests } from '@/dev/demo-data';
import { roleFromSearch, startDemo } from '@/dev/services';

describe('demo mode', () => {
    it('picks the role from ?role=, admin by default', () => {
        expect(roleFromSearch('?role=manager')).toBe('manager');
        expect(roleFromSearch('?role=operator-setup')).toBe('operator-setup');
        expect(roleFromSearch('?role=operator')).toBe('operator');
        expect(roleFromSearch('?role=nonsense')).toBe('admin');
        expect(roleFromSearch('')).toBe('admin');
    });

    it.each([
        ['admin', 'admin'],
        ['operator', 'admin'],
        ['manager', 'manager'],
        ['operator-setup', 'setup-needed'],
    ] as const)('role %s gives the app state %s', async (role, state) => {
        const services = await startDemo('de', `?role=${role}`);
        const app = createAppState(services.ct, services.store);
        await app.start();
        expect(app.state.value).toBe(state);
        expect(app.operator.value).toBe(role === 'operator' || role === 'operator-setup');
    });

    it('has the five demo guests, one expired and one permanent', async () => {
        const now = new Date();
        const guests = demoGuests(now).map((g) => JSON.parse(g) as { username: string; valid: { to: string | null } });
        expect(guests.map((g) => g.username)).toEqual(['gast-k7m2p', 'gast-semester', 'gast-q3x9a', 'gast-z1b4c', 'gast-beamer-saal']);
        expect(guests.filter((g) => g.valid.to === null)).toHaveLength(1);
        expect(guests.filter((g) => g.valid.to !== null && new Date(g.valid.to) <= now)).toHaveLength(1);
        const services = await startDemo('de', '?role=admin');
        expect((await services.store.listGuests()).filter((e) => e.guest)).toHaveLength(5);
    });
});
