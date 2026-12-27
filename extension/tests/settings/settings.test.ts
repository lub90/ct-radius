import { flushPromises, mount } from '@vue/test-utils';
import { MemoryKv } from 'ct-utils';
import { describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';
import { createMemoryHistory } from 'vue-router';
import { SERVICES_KEY, type Services } from '@/app/services';
import { APP_STATE_KEY, type AppStateHandle } from '@/app/useAppState';
import { createAppI18n } from '@/i18n';
import { createAppRouter } from '@/router';
import { RadiusStore } from '@/store/repository';
import GuestSettingsView from '@/settings/GuestSettingsView.vue';
import SettingsView from '@/settings/SettingsView.vue';
import SlipSettingsView from '@/settings/SlipSettingsView.vue';
import VlanSettingsView from '@/settings/VlanSettingsView.vue';

const BASE = {
    allowedVlans: [{ id: 0, name: 'Untagged' }, { id: 30, name: 'Gäste' }],
    defaultVlan: 30, vlanRequired: false, passwordLength: 8, usernameLength: 6, usernamePrefix: 'guest-', guestSSID: 'Gast-WLAN',
    slip: {},
};

async function setup(view: object, opts: { operator?: boolean; extra?: object } = {}) {
    const store = new RadiusStore(new MemoryKv({ settings: [], access: [], guests: [] }));
    await store.saveSettings({ ...BASE, ...opts.extra } as never, null);
    const router = createAppRouter(createMemoryHistory());
    await router.push('/settings');
    const reload = vi.fn(async () => {});
    const handle = { operator: ref(opts.operator ?? false), settings: ref(null), reload } as unknown as AppStateHandle;
    const services = { store, language: 'de' } as unknown as Services;
    const wrapper = mount(view, {
        global: { plugins: [createAppI18n('de'), router], provide: { [SERVICES_KEY as symbol]: services, [APP_STATE_KEY as symbol]: handle } },
    });
    await flushPromises();
    return { wrapper, store, reload };
}
const submit = async (w: { find(s: string): { trigger(e: string): Promise<void> } }) => {
    await w.find('form').trigger('submit');
    await flushPromises();
};

describe('SettingsView', () => {
    it('shows four cards for admins and the setup card only for the operator', async () => {
        const admin = await setup(SettingsView);
        const hrefs = admin.wrapper.findAll('a').map((a) => a.attributes('href'));
        expect(hrefs).toEqual(['/settings/guests', '/settings/vlans', '/settings/slip', '/settings/access']);
        for (const t of ['Gäste', 'VLANs', 'Zettel & Teilen', 'Zugriff']) expect(admin.wrapper.text()).toContain(t);
        expect(admin.wrapper.text()).not.toContain('Einrichtung');

        const op = await setup(SettingsView, { operator: true });
        expect(op.wrapper.findAll('a').map((a) => a.attributes('href'))).toContain('/settings/setup');
        expect(op.wrapper.text()).toContain('Einrichtung');
    });
});

describe('Zettel & Teilen', () => {
    it('saves SSID and slip texts, keeps newlines, leaves other fields alone and reloads the app', async () => {
        const { wrapper, store, reload } = await setup(SlipSettingsView);
        await wrapper.find('[data-test=ssid]').setValue('Neues-WLAN');
        await wrapper.find('[data-test=heading]').setValue('Willkommen');
        await wrapper.find('[data-test=subline]').setValue('Schön, dass du da bist');
        await wrapper.find('[data-test=infoText]').setValue('Zeile 1\nZeile 2\n\nZeile 4');
        await submit(wrapper);
        const read = await store.readSettings();
        if (read.state !== 'ok') throw new Error('not ok');
        expect(read.value.guestSSID).toBe('Neues-WLAN');
        expect(read.value.slip).toEqual({ heading: 'Willkommen', subline: 'Schön, dass du da bist', infoText: 'Zeile 1\nZeile 2\n\nZeile 4' });
        expect(read.value.usernamePrefix).toBe('guest-');
        expect(read.value.revision).toBe(2);
        expect(reload).toHaveBeenCalled();
        expect(wrapper.find('[data-test=saved]').exists()).toBe(true);
        expect((wrapper.find('[data-test=infoText]').element as HTMLTextAreaElement).value).toBe('Zeile 1\nZeile 2\n\nZeile 4');
    });

    it('rejects an empty SSID', async () => {
        const { wrapper } = await setup(SlipSettingsView);
        await wrapper.find('[data-test=ssid]').setValue('  ');
        expect(wrapper.text()).toContain('Der Netzwerkname darf nicht leer sein.');
        expect(wrapper.find('[data-test=save]').attributes('disabled')).toBeDefined();
    });

    it('conflict: stale revision shows the message, keeps the form and writes nothing', async () => {
        const { wrapper, store, reload } = await setup(SlipSettingsView);
        await store.saveSettings({ ...BASE, usernamePrefix: 'other-' } as never, 1); // someone else, revision 2
        await wrapper.find('[data-test=heading]').setValue('Meins');
        await submit(wrapper);
        expect(wrapper.find('[data-test=conflict]').text()).toContain('Jemand hat die Einstellungen inzwischen geändert. Lade die Seite neu');
        expect((wrapper.find('[data-test=heading]').element as HTMLInputElement).value).toBe('Meins');
        const read = await store.readSettings();
        if (read.state !== 'ok') throw new Error('not ok');
        expect(read.value.revision).toBe(2);
        expect(read.value.slip).toEqual({});
        expect(reload).not.toHaveBeenCalled();
    });
});

describe('Gäste', () => {
    it('validates lengths and prefix, saves valid values', async () => {
        const { wrapper, store } = await setup(GuestSettingsView);
        await wrapper.find('[data-test=usernameLength]').setValue('0');
        await wrapper.find('[data-test=passwordLength]').setValue('');
        await wrapper.find('[data-test=prefix]').setValue('');
        expect(wrapper.text()).toContain('Gib eine ganze Zahl ab 1 ein.');
        expect(wrapper.text()).toContain('Der Anfang des Benutzernamens darf nicht leer sein.');
        expect(wrapper.find('[data-test=save]').attributes('disabled')).toBeDefined();

        await wrapper.find('[data-test=usernameLength]').setValue('10');
        await wrapper.find('[data-test=passwordLength]').setValue('12');
        await wrapper.find('[data-test=prefix]').setValue('gast-');
        await wrapper.find('[data-test=specialChars]').setValue('!?');
        await submit(wrapper);
        const read = await store.readSettings();
        if (read.state !== 'ok') throw new Error('not ok');
        expect(read.value).toMatchObject({ usernameLength: 10, passwordLength: 12, usernamePrefix: 'gast-', specialChars: '!?', guestSSID: 'Gast-WLAN' });
    });
});

describe('Gäste: clearing the optional field', () => {
    it('removes specialChars from the stored value and shows it empty', async () => {
        const { wrapper, store } = await setup(GuestSettingsView, { extra: { specialChars: '!?' } });
        expect((wrapper.find('[data-test=specialChars]').element as HTMLInputElement).value).toBe('!?');
        await wrapper.find('[data-test=specialChars]').setValue('');
        await submit(wrapper);
        const read = await store.readSettings();
        if (read.state !== 'ok') throw new Error('not ok');
        expect(read.value.specialChars).toBeUndefined();
        expect((wrapper.find('[data-test=specialChars]').element as HTMLInputElement).value).toBe('');
        expect(wrapper.find('[data-test=saved]').exists()).toBe(true);
        await wrapper.find('[data-test=prefix]').setValue('x-');
        expect(wrapper.find('[data-test=saved]').exists()).toBe(false);
    });
});

describe('VLANs', () => {
    it('shows the config.json reminder', async () => {
        const { wrapper } = await setup(VlanSettingsView);
        expect(wrapper.find('[data-test=reminder]').text()).toContain('config.json');
    });

    it('adds and removes rows and saves list, default and required', async () => {
        const { wrapper, store } = await setup(VlanSettingsView);
        expect(wrapper.findAll('[data-test=vlan-row]')).toHaveLength(2);
        await wrapper.find('[data-test=vlan-add]').trigger('click');
        const rows = wrapper.findAll('[data-test=vlan-row]');
        expect(rows).toHaveLength(3);
        await rows[2]!.find('[data-test=vlan-id]').setValue('40');
        await rows[2]!.find('[data-test=vlan-name]').setValue('Technik');
        await rows[0]!.find('[data-test=vlan-remove]').trigger('click');
        await wrapper.find('[data-test=default-vlan]').setValue('40');
        await wrapper.find('[role=switch]').trigger('click');
        await submit(wrapper);
        const read = await store.readSettings();
        if (read.state !== 'ok') throw new Error('not ok');
        expect(read.value.allowedVlans).toEqual([{ id: 30, name: 'Gäste' }, { id: 40, name: 'Technik' }]);
        expect(read.value.defaultVlan).toBe(40);
        expect(read.value.vlanRequired).toBe(true);
    });

    it('refuses "VLAN ist Pflicht" with an empty list (docs/ct-guests.md: no guest could log in); an empty list alone is fine', async () => {
        const { wrapper } = await setup(VlanSettingsView);
        for (const b of wrapper.findAll('[data-test=vlan-remove]').reverse()) await b.trigger('click');
        expect(wrapper.findAll('[data-test=vlan-row]')).toHaveLength(0);
        expect(wrapper.find('[data-test=save]').attributes('disabled')).toBeUndefined();
        await wrapper.find('[role=switch]').trigger('click');
        expect(wrapper.find('[data-test=vlan-required-error]').text()).toContain('Ohne erlaubte VLANs kann „VLAN ist Pflicht“ nicht eingeschaltet sein');
        expect(wrapper.find('[data-test=save]').attributes('disabled')).toBeDefined();
    });

    it('refuses a default VLAN that is not in the list', async () => {
        const { wrapper } = await setup(VlanSettingsView);
        await wrapper.findAll('[data-test=vlan-remove]')[1]!.trigger('click'); // removes 30, the default
        expect(wrapper.text()).toContain('Das Standard-VLAN muss in der Liste der erlaubten VLANs stehen.');
        expect(wrapper.find('[data-test=save]').attributes('disabled')).toBeDefined();
    });
});

describe('Gäste: the prefix', () => {
    it.each([
        ['guest ', null], // trimmed when saved
        ['gäste.', null],
        ['my guest-', 'Leerzeichen'],
        ['guest#', '#'],
        ['guest..', 'Zwei Punkte hintereinander'],
        ['guest@', 'Nach einem @ muss eine Domain folgen'],
    ])('%j', async (prefix, message) => {
        const { wrapper, store } = await setup(GuestSettingsView);
        await wrapper.find('[data-test=prefix]').setValue(prefix);
        if (message) expect(wrapper.text()).toContain(message);
        await submit(wrapper);
        const read = await store.readSettings();
        if (read.state !== 'ok') throw new Error(read.state);
        expect(read.value.usernamePrefix).toBe(message ? 'guest-' : prefix.trim());
    });
});
