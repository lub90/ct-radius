import { flushPromises, mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { createMemoryHistory } from 'vue-router';
import App from '@/App.vue';
import { SERVICES_KEY, type Services } from '@/app/services';
import { createAppI18n } from '@/i18n';
import { createAppRouter } from '@/router';
import type { Settings } from '@/model/schemas';
import type { Read } from '@/store/repository';
import { createFakeChurchTools } from 'ct-utils/testing';

const WAITING = 'Die Erweiterung wird gerade eingerichtet. Bitte wende dich an deine ChurchTools-Administration.';

async function mountAt(path: string, opts: { settings: Read<Settings>['state'] | 'no-category'; role: 'admin' | 'manager' }) {
    const categories = opts.settings === 'no-category' ? [] : [
        { id: 1, name: 'settings', shorty: 'settings' },
        { id: 3, name: 'guests', shorty: 'guests' },
    ];
    const ct = createFakeChurchTools({
        moduleKey: 'ctradius', moduleId: 1, currentPersonId: 1, persons: [], groups: [], categories, values: [],
        permissions: {
            view: true, 'create custom category': false,
            'view custom category': [1, 3], 'edit custom category': [], 'delete custom category': [],
            'view custom data': [1, 3], 'create custom data': [3],
            'edit custom data': opts.role === 'admin' ? [1, 3] : [3], 'delete custom data': [],
        },
    });
    const state = opts.settings === 'no-category' ? 'missing' : opts.settings;
    const store = {
        readSettings: async () => ({ state, value: {}, valueId: 1 }) as unknown as Read<Settings>,
        readAccess: async () => ({ state: 'missing' }) as Read<never>,
    };
    const router = createAppRouter(createMemoryHistory());
    await router.push(path);
    const services = { ct, store, language: 'de' } as unknown as Services;
    const wrapper = mount(App, { global: { plugins: [createAppI18n('de'), router], provide: { [SERVICES_KEY as symbol]: services } } });
    await flushPromises();
    return wrapper;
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
});
