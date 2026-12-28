import { flushPromises, mount } from '@vue/test-utils';
import { CtHttpError, MemoryKv } from 'ct-utils';
import { describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';
import { createMemoryHistory } from 'vue-router';
import { SERVICES_KEY, type Services } from '@/app/services';
import { APP_STATE_KEY, type AppStateHandle } from '@/app/useAppState';
import GuestFormView from '@/guests/GuestFormView.vue';
import GuestResultView from '@/guests/GuestResultView.vue';
import { allowedSpecialChars, generatePassword, generateUsername } from '@/guests/guestRules';
import { createAppI18n } from '@/i18n';
import { createAppRouter } from '@/router';
import { RadiusStore } from '@/store/repository';

const NOW = new Date('2026-11-16T10:00:30+01:00');
const BASE = {
    allowedVlans: [{ id: 0, name: 'Untagged' }, { id: 30, name: 'Gäste' }],
    defaultVlan: 30, vlanRequired: false, passwordLength: 8, usernameLength: 6, usernamePrefix: 'guest-', guestSSID: 'Gast-WLAN',
};
const CONFIRM = 'Ich habe das verstanden und kümmere mich darum, den Zugang zu löschen, wenn er nicht mehr gebraucht wird.';
const json = (o: object) => JSON.stringify({ username: 'guest-abcdef', password: 'abcdefg1!', valid: { from: '2026-11-01T09:00:00.000Z', to: '2026-12-01T09:00:00.000Z' }, ...o });

async function setup(path: string, opts: { settings?: object; values?: string[]; now?: Date } = {}) {
    const store = new RadiusStore(new MemoryKv({ settings: [], access: [], guests: opts.values ?? [] }));
    const router = createAppRouter(createMemoryHistory());
    await router.push(path);
    const handle = { settings: ref({ ...BASE, ...opts.settings }) } as unknown as AppStateHandle;
    const services = { store, language: 'de', now: () => opts.now ?? NOW } as unknown as Services;
    const view = path.endsWith('/done') ? GuestResultView : GuestFormView;
    const wrapper = mount(view, {
        global: { plugins: [createAppI18n('de'), router], provide: { [SERVICES_KEY as symbol]: services, [APP_STATE_KEY as symbol]: handle } },
    });
    await flushPromises();
    return { wrapper, store, router };
}
type W = Awaited<ReturnType<typeof setup>>['wrapper'];
const save = (w: W) => w.find('[data-test=save]');
const disabled = (w: W) => save(w).attributes('disabled') !== undefined;
const stored = async (store: RadiusStore) => (await store.listGuests())[0]!;
const textInput = (w: W, value: string) => w.findAll('input').find((i) => i.element.value === value)!;

const usernameInput = (w: W) => w.findAll('input[type=text]')[0]!;

describe('GuestFormView: permanent access', () => {
    it('checking it disables "Gültig bis", shows the banner and requires the confirmation and the note', async () => {
        const { wrapper } = await setup('/guests/new');
        expect(wrapper.find('[data-test=to]').attributes('type')).toBe('datetime-local');
        expect(wrapper.text()).not.toContain('Ein Dauerzugang läuft nie ab.');
        expect(disabled(wrapper)).toBe(false);

        await wrapper.find('[data-test=permanent]').setValue(true);
        const to = wrapper.find('[data-test=to]');
        expect((to.element as HTMLInputElement).value).toBe('kein Ende');
        expect(to.attributes('disabled')).toBeDefined();
        expect(wrapper.text()).toContain('Ein Dauerzugang läuft nie ab.');
        expect(wrapper.text()).toContain('Er bleibt gültig, bis jemand ihn löscht');
        expect(wrapper.text()).toContain(CONFIRM);
        expect(wrapper.text()).toContain('Braucht den ct-radius-Server ab Version 1.1.0');
        expect(disabled(wrapper)).toBe(true);

        await wrapper.find('[data-test=confirm]').setValue(true);
        expect(disabled(wrapper)).toBe(true); // note still missing
        expect(wrapper.text()).toContain('Bei einem Dauerzugang ist die Notiz Pflicht');
        await wrapper.find('textarea').setValue('Beamer großer Saal');
        expect(disabled(wrapper)).toBe(false);
    });

    it('creates the permanent guest (to = null) and goes to the result page', async () => {
        const { wrapper, store, router } = await setup('/guests/new');
        await wrapper.find('[data-test=permanent]').setValue(true);
        await wrapper.find('[data-test=confirm]').setValue(true);
        await wrapper.find('textarea').setValue('Beamer');
        await wrapper.find('form').trigger('submit');
        await flushPromises();
        const entry = await stored(store);
        expect(entry.guest!.valid.to).toBeNull();
        expect(entry.guest!.username.startsWith('guest-')).toBe(true);
        expect(entry.guest!.assignedVlan).toBe(30);
        expect(router.currentRoute.value.path).toBe(`/guests/${entry.valueId}/done`);
    });

    it('editing a stored permanent guest shows the banner without the confirmation', async () => {
        const { wrapper, store } = await setup('/guests/1/edit', { values: [json({ valid: { from: '2026-11-01T09:00:00.000Z', to: null }, comment: 'Beamer' })] });
        expect(wrapper.text()).toContain('Ein Dauerzugang läuft nie ab.');
        expect(wrapper.find('[data-test=confirm]').exists()).toBe(false);
        expect(disabled(wrapper)).toBe(false);
        await wrapper.find('form').trigger('submit');
        await flushPromises();
        expect((await stored(store)).guest!.valid.to).toBeNull();
    });

    it('switching a fixed guest to permanent asks for the confirmation', async () => {
        const { wrapper } = await setup('/guests/1/edit', { values: [json({ comment: 'x' })] });
        expect(wrapper.text()).not.toContain('Ein Dauerzugang läuft nie ab.');
        await wrapper.find('[data-test=permanent]').setValue(true);
        expect(wrapper.find('[data-test=confirm]').exists()).toBe(true);
        expect(disabled(wrapper)).toBe(true);
        await wrapper.find('[data-test=confirm]').setValue(true);
        expect(disabled(wrapper)).toBe(false);
    });
});

describe('GuestFormView: usernames that can log in', () => {
    it.each([
        ['anna b', 'Diese Zeichen funktionieren bei der Anmeldung nicht: Leerzeichen'],
        ['anna#30', 'Diese Zeichen funktionieren bei der Anmeldung nicht: #'],
        ['anna..b', 'Zwei Punkte hintereinander'],
        ['annabel.', 'ein Punkt am Ende'],
        ['anna@home', 'Nach einem @ muss eine Domain folgen, zum Beispiel „name@example.org“'],
    ])('%s is refused with a message', async (name, message) => {
        const { wrapper, store } = await setup('/guests/new');
        await usernameInput(wrapper).setValue(name);
        expect(wrapper.text()).toContain(message);
        expect(disabled(wrapper)).toBe(true);
        await wrapper.find('form').trigger('submit');
        await flushPromises();
        expect(await store.listGuests()).toEqual([]);
    });

    it.each(['jörg-ä', 'anna@example.org', 'an.na.b'])('%s is accepted', async (name) => {
        const { wrapper, store } = await setup('/guests/new');
        await usernameInput(wrapper).setValue(name);
        await wrapper.find('form').trigger('submit');
        await flushPromises();
        expect((await stored(store)).guest!.username).toBe(`guest-${name}`);
    });

    it('the whole name counts, with the prefix', async () => {
        const { wrapper } = await setup('/guests/new', { settings: { usernamePrefix: 'guest.' } });
        await usernameInput(wrapper).setValue('.annabel');
        expect(wrapper.text()).toContain('Zwei Punkte hintereinander');
        expect(disabled(wrapper)).toBe(true);
    });

    it('a stored guest with such a name says why it has to change', async () => {
        const { wrapper } = await setup('/guests/1/edit', { values: [json({ username: 'guest-anna b' })] });
        expect(wrapper.text()).toContain('Leerzeichen');
        expect(disabled(wrapper)).toBe(true);
    });
});

describe('GuestFormView: validity', () => {
    it('to <= from shows the range error and blocks saving', async () => {
        const { wrapper } = await setup('/guests/new');
        await wrapper.find('[data-test=to]').setValue('2026-11-16T10:00');
        expect(wrapper.text()).toContain('Das Ende muss nach dem Beginn liegen.');
        expect(disabled(wrapper)).toBe(true);
        await wrapper.find('[data-test=to]').setValue('2026-11-17T10:00');
        expect(wrapper.text()).not.toContain('Das Ende muss nach dem Beginn liegen.');
        expect(disabled(wrapper)).toBe(false);
    });

    it('defaults: from = now (to the minute), to = one day later', async () => {
        const { wrapper } = await setup('/guests/new');
        expect((wrapper.find('[data-test=from]').element as HTMLInputElement).value).toBe('2026-11-16T10:00');
        expect((wrapper.find('[data-test=to]').element as HTMLInputElement).value).toBe('2026-11-17T10:00');
    });

    it('default "to" is the next calendar day at the same time, also over the DST switch', async () => {
        // 28.03.2027 has 23 hours in Berlin: + 24 h in ms would give 11:00.
        const { wrapper } = await setup('/guests/new', { now: new Date('2027-03-27T10:00:00+01:00') });
        expect((wrapper.find('[data-test=from]').element as HTMLInputElement).value).toBe('2027-03-27T10:00');
        expect((wrapper.find('[data-test=to]').element as HTMLInputElement).value).toBe('2027-03-28T10:00');
    });

    it('an expired guest can be edited and saved; untouched times stay exact', async () => {
        const expired = json({ valid: { from: '2025-03-28T21:00:00.123Z', to: '2025-03-29T20:30:00.456Z' }, comment: 'alt' });
        const { wrapper, store, router } = await setup('/guests/1/edit', { values: [expired] });
        await wrapper.find('textarea').setValue('geändert');
        await wrapper.find('form').trigger('submit');
        await flushPromises();
        const g = (await stored(store)).guest!;
        expect(g.valid.from.toISOString()).toBe('2025-03-28T21:00:00.123Z');
        expect(g.valid.to!.toISOString()).toBe('2025-03-29T20:30:00.456Z');
        expect(g.comment).toBe('geändert');
        expect(g.username).toBe('guest-abcdef');
        expect(g.password).toBe('abcdefg1!');
        expect(router.currentRoute.value.path).toBe('/guests');
    });
});

describe('GuestFormView: VLAN and credentials', () => {
    const hasVlan = (w: W) => w.find('select').exists();

    it('VLAN field hidden when allowedVlans is empty and no assignedVlan is stored', async () => {
        const { wrapper, store } = await setup('/guests/new', { settings: { allowedVlans: [] } });
        expect(hasVlan(wrapper)).toBe(false);
        await wrapper.find('form').trigger('submit');
        await flushPromises();
        expect('assignedVlan' in (await stored(store)).guest!).toBe(false);
    });

    it('required VLAN: no empty option; blocks saving when none is chosen', async () => {
        const { wrapper } = await setup('/guests/new', { settings: { vlanRequired: true, defaultVlan: 99 } });
        expect(hasVlan(wrapper)).toBe(true);
        expect(wrapper.find('option[value=""]').exists()).toBe(false);
        expect(disabled(wrapper)).toBe(true);
    });

    it('VLAN 0 satisfies a required VLAN and is kept on edit', async () => {
        const { wrapper, store } = await setup('/guests/1/edit', { settings: { vlanRequired: true }, values: [json({ assignedVlan: 0 })] });
        expect(disabled(wrapper)).toBe(false);
        await wrapper.find('form').trigger('submit');
        await flushPromises();
        expect((await stored(store)).guest!.assignedVlan).toBe(0);
    });

    it('optional VLAN can be cleared; default only prefilled when offered', async () => {
        const a = await setup('/guests/new', { settings: { defaultVlan: 99 } });
        expect(a.wrapper.find('option[value=""]').exists()).toBe(true);
        await a.wrapper.find('form').trigger('submit');
        await flushPromises();
        expect('assignedVlan' in (await stored(a.store)).guest!).toBe(false);
    });

    it('a stored VLAN that is no longer allowed shows as its own option, selected, and is kept', async () => {
        const { wrapper, store } = await setup('/guests/1/edit', { values: [json({ assignedVlan: 77 })] });
        const select = wrapper.find('select').element as HTMLSelectElement;
        expect(select.value).toBe('77');
        expect(select.selectedOptions[0]!.textContent!.trim()).toBe('VLAN 77 (nicht mehr erlaubt)');
        await wrapper.find('form').trigger('submit');
        await flushPromises();
        expect((await stored(store)).guest!.assignedVlan).toBe(77);
    });

    it.each([0, 77])('a stored VLAN %i is shown and kept when the settings offer no VLANs', async (id) => {
        const { wrapper, store } = await setup('/guests/1/edit', { settings: { allowedVlans: [] }, values: [json({ assignedVlan: id })] });
        const select = wrapper.find('select').element as HTMLSelectElement;
        expect(select.selectedOptions[0]!.textContent!.trim()).toBe(`VLAN ${id} (nicht mehr erlaubt)`);
        await wrapper.find('form').trigger('submit');
        await flushPromises();
        expect((await stored(store)).guest!.assignedVlan).toBe(id);
    });

    it.each([false, true])('a stored VLAN can be cleared on purpose when the settings offer no VLANs (vlanRequired: %s)', async (vlanRequired) => {
        const { wrapper, store } = await setup('/guests/1/edit', { settings: { allowedVlans: [], vlanRequired }, values: [json({ assignedVlan: 77 })] });
        await wrapper.find('select').setValue('');
        expect(hasVlan(wrapper)).toBe(true);
        await wrapper.find('form').trigger('submit');
        await flushPromises();
        expect('assignedVlan' in (await stored(store)).guest!).toBe(false);
    });

    it('an allowed stored VLAN gets no extra option', async () => {
        const { wrapper } = await setup('/guests/1/edit', { values: [json({ assignedVlan: 30 })] });
        expect(wrapper.text()).not.toContain('nicht mehr erlaubt');
        expect((wrapper.find('select').element as HTMLSelectElement).value).toBe('30');
    });

    it('a password with a refused character shows the allowed characters and blocks saving', async () => {
        const { wrapper } = await setup('/guests/1/edit', { values: [json({})] });
        expect(disabled(wrapper)).toBe(false);
        await textInput(wrapper, 'abcdefg1!').setValue('abcdefg1! é');
        expect(disabled(wrapper)).toBe(true);
        const text = wrapper.text();
        expect(text).toContain('Nicht erlaubt:');
        expect(text).toContain('Leerzeichen');
        for (const c of allowedSpecialChars(BASE)) expect(text).toContain(c);
    });

    it('generated username and password pass the form check', async () => {
        const username = generateUsername(BASE.usernameLength);
        const password = generatePassword(BASE.passwordLength, allowedSpecialChars(BASE));
        const { wrapper } = await setup('/guests/1/edit', { values: [json({ username: 'guest-' + username, password })] });
        expect(disabled(wrapper)).toBe(false);
    });

    it('create prefixes the username; edit keeps an old unprefixed name', async () => {
        const c = await setup('/guests/new');
        await c.wrapper.find('form').trigger('submit');
        await flushPromises();
        const name = (await stored(c.store)).guest!.username;
        expect(name).toMatch(/^guest-[a-z]{6}$/);

        const e = await setup('/guests/1/edit', { values: [json({ username: 'oldname1' })] });
        await e.wrapper.find('form').trigger('submit');
        await flushPromises();
        expect((await stored(e.store)).guest!.username).toBe('oldname1');
    });
});

describe('GuestFormView: username taken', () => {
    const TAKEN = 'Diesen Benutzernamen hat schon ein anderer Gast';

    it('create: a name an expired guest has (case and spaces aside) is refused with a field error naming it', async () => {
        const expired = json({ username: 'guest-abcdef', valid: { from: '2025-01-01T09:00:00.000Z', to: '2025-01-02T09:00:00.000Z' } });
        const { wrapper, store, router } = await setup('/guests/new', { values: [expired] });
        await usernameInput(wrapper).setValue('ABCdef ');
        await wrapper.find('form').trigger('submit');
        await flushPromises();
        expect(wrapper.text()).toContain(TAKEN);
        expect(wrapper.text()).toContain('guest-abcdef');
        expect(await store.listGuests()).toHaveLength(1);
        expect(router.currentRoute.value.path).toBe('/guests/new');
        expect(disabled(wrapper)).toBe(true);

        await usernameInput(wrapper).setValue('xyzxyz');
        expect(wrapper.text()).not.toContain(TAKEN);
        await wrapper.find('form').trigger('submit');
        await flushPromises();
        expect(await store.listGuests()).toHaveLength(2);
    });

    it('create: a faulty stored entry with a readable username counts too', async () => {
        const { wrapper, store } = await setup('/guests/new', { values: [JSON.stringify({ username: 'guest-qqqqqq' })] });
        await usernameInput(wrapper).setValue('qqqqqq');
        await wrapper.find('form').trigger('submit');
        await flushPromises();
        expect(wrapper.text()).toContain(TAKEN);
        expect(await store.listGuests()).toHaveLength(1);
    });

    it('edit: keeping its own name saves; taking another guest’s name is refused', async () => {
        const values = [json({ username: 'guest-aaaaaa' }), json({ username: 'guest-bbbbbb' })];
        const a = await setup('/guests/1/edit', { values });
        await a.wrapper.find('form').trigger('submit');
        await flushPromises();
        expect(a.wrapper.text()).not.toContain(TAKEN);
        expect(a.router.currentRoute.value.path).toBe('/guests');

        const b = await setup('/guests/1/edit', { values });
        await usernameInput(b.wrapper).setValue('BBBBBB');
        await b.wrapper.find('form').trigger('submit');
        await flushPromises();
        expect(b.wrapper.text()).toContain(TAKEN);
        expect(b.wrapper.text()).toContain('guest-bbbbbb');
        expect((await b.store.listGuests()).find((e) => e.valueId === 1)!.guest!.username).toBe('guest-aaaaaa');
    });
});

describe('GuestFormView: somebody else saved meanwhile', () => {
    const alert = (w: W) => w.find('[data-test=conflict]');
    const submit = async (w: W) => {
        await w.find('form').trigger('submit');
        await flushPromises();
    };

    it('changed: saves nothing, and reloading shows the stored guest, which then saves', async () => {
        const { wrapper, store, router } = await setup('/guests/1/edit', { values: [json({ comment: 'old' })] });
        const theirs = (await stored(store)).guest!;
        await store.updateGuest(1, { ...theirs, comment: 'theirs', valid: { ...theirs.valid, to: null } });
        await wrapper.find('textarea').setValue('mine');
        await submit(wrapper);
        expect(alert(wrapper).text()).toContain('Jemand anderes hat diesen Gast geändert');
        expect((wrapper.find('textarea').element as HTMLTextAreaElement).value).toBe('mine');
        expect(disabled(wrapper)).toBe(true);
        expect((await stored(store)).guest!.comment).toBe('theirs');

        await wrapper.find('[data-test=reload]').trigger('click');
        await flushPromises();
        expect(alert(wrapper).exists()).toBe(false);
        expect((wrapper.find('textarea').element as HTMLTextAreaElement).value).toBe('theirs');
        expect((wrapper.find('[data-test=permanent]').element as HTMLInputElement).checked).toBe(true);
        // The old end date must not come back with "permanent" off
        await wrapper.find('[data-test=permanent]').setValue(false);
        expect(wrapper.findAll('input[type=datetime-local]').map((i) => (i.element as HTMLInputElement).value)[1]).toBe('');
        expect(disabled(wrapper)).toBe(true);
        await wrapper.find('[data-test=permanent]').setValue(true);
        await wrapper.find('textarea').setValue('mine now');
        await submit(wrapper);
        expect((await stored(store)).guest!.comment).toBe('mine now');
        expect(router.currentRoute.value.path).toBe('/guests');
    });

    it('deleted: saves nothing, and reloading says the guest is gone', async () => {
        const { wrapper, store } = await setup('/guests/1/edit', { values: [json({})] });
        await store.deleteGuest(1);
        await submit(wrapper);
        expect(alert(wrapper).text()).toContain('Jemand anderes hat diesen Gast gelöscht');
        expect(await store.listGuests()).toHaveLength(0);
        await wrapper.find('[data-test=reload]').trigger('click');
        await flushPromises();
        expect(wrapper.text()).toContain('Dieser Gast wurde nicht gefunden.');
        expect(wrapper.find('form').exists()).toBe(false);
    });

    it('reloading a guest that is no longer permanent clears the permanent state', async () => {
        const { wrapper, store } = await setup('/guests/1/edit', { values: [json({ valid: { from: '2026-11-01T09:00:00.000Z', to: null }, comment: 'x' })] });
        const theirs = (await stored(store)).guest!;
        await store.updateGuest(1, { ...theirs, valid: { ...theirs.valid, to: new Date('2026-12-01T09:00:00.000Z') } });
        await submit(wrapper);
        await wrapper.find('[data-test=reload]').trigger('click');
        await flushPromises();
        await wrapper.find('[data-test=permanent]').setValue(true);
        expect(wrapper.find('[data-test=confirm]').exists()).toBe(true);
    });

    it('same name saved at the same moment: the new guest is taken back and the form asks for another name', async () => {
        const { wrapper, store, router } = await setup('/guests/new');
        const create = store.createGuest.bind(store);
        vi.spyOn(store, 'createGuest').mockImplementationOnce(async (g) => {
            const own = await create(g);
            await create(g);
            return own;
        });
        await submit(wrapper);
        expect(wrapper.text()).toContain('Diesen Benutzernamen hat schon ein anderer Gast');
        expect(await store.listGuests()).toHaveLength(1);
        expect(router.currentRoute.value.path).toBe('/guests/new');
    });

    it('a duplicate that could not be taken back is named and blocks saving again', async () => {
        const { wrapper, store } = await setup('/guests/new');
        const create = store.createGuest.bind(store);
        vi.spyOn(store, 'createGuest').mockImplementationOnce(async (g) => {
            const own = await create(g);
            await create(g);
            return own;
        });
        vi.spyOn(store, 'deleteGuest').mockRejectedValue(new Error('offline'));
        await submit(wrapper);
        const name = (await stored(store)).guest!.username;
        expect(alert(wrapper).text()).toContain(name);
        expect(alert(wrapper).text()).toContain('gibt es jetzt doppelt');
        expect(alert(wrapper).text()).toContain('Öffne die Gästeliste');
        expect(wrapper.find('[data-test=reload]').exists()).toBe(false);
        expect(disabled(wrapper)).toBe(true);
        const reads = vi.spyOn(store, 'listGuests');
        await submit(wrapper); // Enter in a field submits, too
        expect(reads).not.toHaveBeenCalled();
    });

    it('a guest changed right after the save: says it was saved, offers no reload', async () => {
        const { wrapper, store } = await setup('/guests/new');
        const create = store.createGuest.bind(store);
        vi.spyOn(store, 'createGuest').mockImplementationOnce(async (g) => {
            const own = await create(g);
            await store.updateGuest(own.valueId, { ...g, comment: 'theirs' });
            return own;
        });
        await submit(wrapper);
        expect(alert(wrapper).text()).toContain('Dein Speichern hat geklappt');
        expect(wrapper.find('[data-test=reload]').exists()).toBe(false);
        expect(disabled(wrapper)).toBe(true);
    });

    it('a save that could not be checked names the guest and sends the user to the list', async () => {
        const { wrapper, store } = await setup('/guests/new');
        const list = store.listGuests.bind(store);
        vi.spyOn(store, 'listGuests').mockImplementationOnce(list).mockRejectedValue(new Error('offline'));
        await submit(wrapper);
        expect(alert(wrapper).text().replace(/[\u2068\u2069]/g, '')).toContain(
            `Ob der Gast guest-${(usernameInput(wrapper).element as HTMLInputElement).value} gespeichert wurde, ließ sich nicht prüfen. Öffne die Gästeliste`,
        );
        expect(wrapper.find('[data-test=reload]').exists()).toBe(false);
        expect(disabled(wrapper)).toBe(true);
    });

    it('a rename taken back keeps the input, and another name saves', async () => {
        const { wrapper, store, router } = await setup('/guests/1/edit', { values: [json({ username: 'guest-aaaaaa' })] });
        const update = store.updateGuest.bind(store);
        vi.spyOn(store, 'updateGuest').mockImplementationOnce(async (id, g) => {
            const own = await update(id, g);
            await store.createGuest(g);
            return own;
        });
        await usernameInput(wrapper).setValue('bbbbbb');
        await submit(wrapper);
        expect(wrapper.text()).toContain('Diesen Benutzernamen hat schon ein anderer Gast');
        expect((usernameInput(wrapper).element as HTMLInputElement).value).toBe('bbbbbb');
        expect((await stored(store)).guest!.username).toBe('guest-aaaaaa');
        await usernameInput(wrapper).setValue('cccccc');
        await submit(wrapper);
        expect((await stored(store)).guest!.username).toBe('guest-cccccc');
        expect(router.currentRoute.value.path).toBe('/guests');
    });

    it('reloading forgets the confirmation of a permanent access and an earlier save error', async () => {
        const { wrapper, store } = await setup('/guests/1/edit', { values: [json({ comment: 'x' })] });
        vi.spyOn(store, 'updateGuest').mockRejectedValueOnce(new CtHttpError(400));
        await wrapper.find('textarea').setValue('y');
        await submit(wrapper);
        expect(wrapper.text()).toContain('konnte nicht gespeichert werden');
        await wrapper.find('[data-test=permanent]').setValue(true);
        await wrapper.find('[data-test=confirm]').setValue(true);
        await store.updateGuest(1, { ...(await stored(store)).guest!, comment: 'theirs' });
        await submit(wrapper);
        await wrapper.find('[data-test=reload]').trigger('click');
        await flushPromises();
        expect(wrapper.text()).not.toContain('konnte nicht gespeichert werden');
        await wrapper.find('[data-test=permanent]').setValue(true);
        expect((wrapper.find('[data-test=confirm]').element as HTMLInputElement).checked).toBe(false);
        expect(disabled(wrapper)).toBe(true);
    });
});

describe('GuestResultView', () => {
    it('shows SSID, username and password of the stored guest', async () => {
        const { wrapper } = await setup('/guests/1/done', { values: [json({})] });
        expect(wrapper.find('[data-test=ssid]').text()).toBe('Gast-WLAN');
        expect(wrapper.find('[data-test=username]').text()).toBe('guest-abcdef');
        expect(wrapper.find('[data-test=password]').text()).toBe('abcdefg1!');
        expect(wrapper.find('[data-test=print-share-bar]').exists()).toBe(true);
    });

    it('shows an error for an unknown guest', async () => {
        const { wrapper } = await setup('/guests/9/done');
        expect(wrapper.text()).toContain('Dieser Gast wurde nicht gefunden.');
    });
});
