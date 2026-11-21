import { flushPromises, mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { createMemoryHistory } from 'vue-router';
import App from '@/App.vue';
import { SERVICES_KEY, type Services } from '@/app/services';
import { APP_STATE_KEY, type AppStateHandle } from '@/app/useAppState';
import { createAppI18n } from '@/i18n';
import { createAppRouter } from '@/router';
import type { Settings } from '@/model/schemas';
import type { Read } from '@/store/repository';
import { createFakeChurchTools } from 'ct-utils/testing';

const WAITING = 'Die Erweiterung wird gerade eingerichtet. Bitte wende dich an deine ChurchTools-Administration.';

type Opts = { settings: Read<Settings>['state'] | 'no-category'; role: 'admin' | 'manager'; operator?: boolean; names?: string[] };

async function mountAt(path: string, opts: Opts) {
    const all = [{ id: 1, name: 'settings', shorty: 'settings' }, { id: 2, name: 'access', shorty: 'access' }, { id: 3, name: 'guests', shorty: 'guests' }];
    const categories = opts.settings === 'no-category' ? [] : all.filter((c) => (opts.names ?? ['settings', 'access', 'guests']).includes(c.name));
    const ct = createFakeChurchTools({
        moduleKey: 'ctradius', moduleId: 1, currentPersonId: 1, ...(opts.operator ? { superAdminIds: [1] } : {}), persons: [{ id: 1, firstName: 'A', lastName: 'B' }], groups: [], categories, values: [],
        permissions: {
            view: true, 'create custom category': opts.operator === true,
            'view custom category': [1, 2, 3], 'edit custom category': [], 'delete custom category': [],
            'view custom data': [1, 2, 3], 'create custom data': [3],
            'edit custom data': opts.role === 'admin' ? [1, 2, 3] : [3], 'delete custom data': [],
        },
    });
    const current = { state: opts.settings === 'no-category' ? 'missing' : opts.settings };
    const store = {
        readSettings: async () => { const state = current.state; return ({ state, value: {}, valueId: 1 }) as unknown as Read<Settings>; },
        readAccess: async () => ({ state: 'missing' }) as Read<never>,
    };
    const router = createAppRouter(createMemoryHistory());
    await router.push(path);
    const services = { ct, store, language: 'de' } as unknown as Services;
    const wrapper = mount(App, { global: { plugins: [createAppI18n('de'), router], provide: { [SERVICES_KEY as symbol]: services } } });
    await flushPromises();
    return Object.assign(wrapper, { current, router, store });
}

describe('App frame', () => {
    it('admin: ceu frame with the full German navigation', async () => {
        const wrapper = await mountAt('/about', { settings: 'ok', role: 'admin' });
        expect(wrapper.find('.ceu').exists()).toBe(true);
        const nav = wrapper.find('nav').text();
        expect(nav).toContain('WLAN-Gäste');
        expect(nav).toContain('Einstellungen');
        expect(nav).toContain('Über');
    });

    it('manager: no Einstellungen nav, missing-rights banner on /settings', async () => {
        const wrapper = await mountAt('/settings', { settings: 'ok', role: 'manager' });
        expect(wrapper.find('nav').text()).not.toContain('Einstellungen');
        expect(wrapper.text()).toContain('Dafür fehlen dir die Rechte.');
    });

    it('non-operator in setup-needed sees the waiting text', async () => {
        const wrapper = await mountAt('/guests', { settings: 'legacy', role: 'admin' });
        expect(wrapper.text()).toContain(WAITING);
        expect(wrapper.find('nav').exists() ? wrapper.find('nav').text() : '').not.toContain('Einstellungen');
    });

    it('missing categories count as setup-needed', async () => {
        const wrapper = await mountAt('/guests', { settings: 'no-category', role: 'admin' });
        expect(wrapper.text()).toContain(WAITING);
    });

    it('a manager without access category is fine; an admin without it is setup-needed', async () => {
        const manager = await mountAt('/guests', { settings: 'ok', role: 'manager', names: ['settings', 'guests'] });
        expect(manager.text()).not.toContain(WAITING);
        const admin = await mountAt('/guests', { settings: 'ok', role: 'admin', names: ['settings', 'guests'] });
        expect(admin.text()).toContain(WAITING);
        const noGuests = await mountAt('/guests', { settings: 'ok', role: 'manager', names: ['settings', 'access'] });
        expect(noGuests.text()).toContain(WAITING);
    });

    it('operator in setup-needed gets the setup route component on any path', async () => {
        const wrapper = await mountAt('/guests', { settings: 'missing', role: 'admin', operator: true });
        expect(wrapper.text()).not.toContain(WAITING);
        expect(wrapper.text()).toContain('Einrichtung');
        expect(wrapper.text()).toContain('Der Assistent richtet ct-radius in ChurchTools ein');
    });

    it('reload() moves setup-needed to admin once settings are ok', async () => {
        const wrapper = await mountAt('/about', { settings: 'missing', role: 'admin' });
        expect(wrapper.text()).toContain(WAITING);
        wrapper.current.state = 'ok';
        const provides = (wrapper.vm.$ as unknown as { provides: Record<symbol, AppStateHandle> }).provides;
        const handle = provides[APP_STATE_KEY as symbol]!;
        await handle.reload();
        await flushPromises();
        expect(wrapper.find('nav').text()).toContain('Einstellungen');
        expect(wrapper.text()).not.toContain(WAITING);
    });

    it('overlapping reload()s: the older one finishing last does not overwrite the newer result', async () => {
        const wrapper = await mountAt('/about', { settings: 'missing', role: 'admin' });
        expect(wrapper.text()).toContain(WAITING);
        const gates: (() => void)[] = [];
        const results = ['missing', 'ok'] as const;
        let call = 0;
        wrapper.store.readSettings = async () => {
            const mine = results[call++]!;
            await new Promise<void>((resolve) => gates.push(resolve));
            return { state: mine, value: {}, valueId: 1 } as unknown as Read<Settings>;
        };
        const provides = (wrapper.vm.$ as unknown as { provides: Record<symbol, AppStateHandle> }).provides;
        const handle = provides[APP_STATE_KEY as symbol]!;
        const first = handle.reload();
        await flushPromises();
        const second = handle.reload();
        await flushPromises();
        gates[1]!();
        await second;
        gates[0]!();
        await first;
        await flushPromises();
        expect(handle.state.value).toBe('admin');
    });
});
