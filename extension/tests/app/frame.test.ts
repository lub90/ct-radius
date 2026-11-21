import { flushPromises, mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { createMemoryHistory } from 'vue-router';
import App from '@/App.vue';
import { SERVICES_KEY, type Services } from '@/app/services';
import { createAppI18n } from '@/i18n';
import { createAppRouter } from '@/router';
import { createFakeChurchTools } from 'ct-utils/testing';

describe('App frame', () => {
    it('renders the ceu frame with the German navigation', async () => {
        const router = createAppRouter(createMemoryHistory());
        await router.push('/about');
        const services = { ct: createFakeChurchTools({
                moduleKey: 'ctradius',
                moduleId: 1,
                currentPersonId: 1,
                persons: [],
                groups: [],
                categories: [],
                values: [],
                permissions: { view: true, 'create custom category': false, 'view custom category': [], 'edit custom category': [], 'delete custom category': [], 'view custom data': [], 'create custom data': [], 'edit custom data': [], 'delete custom data': [] },
            }), store: undefined, language: 'de' } as unknown as Services;
        const wrapper = mount(App, { global: { plugins: [createAppI18n('de'), router], provide: { [SERVICES_KEY as symbol]: services } } });
        await flushPromises();
        expect(wrapper.find('.ceu').exists()).toBe(true);
        const nav = wrapper.find('nav');
        expect(nav.text()).toContain('WLAN-Gäste');
        expect(nav.text()).toContain('Über');
    });
});
