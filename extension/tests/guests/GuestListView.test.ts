import { flushPromises, mount } from '@vue/test-utils';
import { MemoryKv } from 'ct-utils';
import { answerConfirm, pendingConfirm } from 'ct-extension-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';
import { createMemoryHistory } from 'vue-router';
import { SERVICES_KEY, type Services } from '@/app/services';
import { APP_STATE_KEY, type AppStateHandle } from '@/app/useAppState';
import GuestListView from '@/guests/GuestListView.vue';
import { createAppI18n } from '@/i18n';
import { createAppRouter } from '@/router';
import { RadiusStore } from '@/store/repository';

const NOW = new Date('2026-11-16T10:00:00+01:00');
const json = (username: string, from: string, to: string | null, extra: object = {}) =>
    JSON.stringify({ username, password: 'pw', valid: { from, to }, ...extra });

const VALUES = [
    json('active-1', '2026-11-01T00:00:00+01:00', '2026-11-18T22:00:00+01:00', { assignedVlan: 20, comment: 'Beamer' }),
    json('perm-1', '2025-03-01T00:00:00+01:00', null, { assignedVlan: 99 }),
    json('old-1', '2025-11-01T00:00:00+01:00', '2025-11-10T18:00:00+01:00'),
    json('soon-1', '2026-12-20T09:00:00+01:00', '2027-01-05T17:00:00+01:00'),
    '{"broken": true}',
];

async function mountList(values = VALUES) {
    const store = new RadiusStore(new MemoryKv({ settings: [], access: [], guests: values }));
    const deleteGuest = vi.spyOn(store, 'deleteGuest');
    const router = createAppRouter(createMemoryHistory());
    await router.push('/guests');
    const settings = ref({ allowedVlans: [{ id: 20, name: 'Gäste' }] });
    const handle = { settings } as unknown as AppStateHandle;
    const services = { store, language: 'de', now: () => NOW } as unknown as Services;
    const wrapper = mount(GuestListView, {
        global: { plugins: [createAppI18n('de'), router], provide: { [SERVICES_KEY as symbol]: services, [APP_STATE_KEY as symbol]: handle } },
    });
    await flushPromises();
    return { wrapper, deleteGuest, router, store };
}

const names = (w: Awaited<ReturnType<typeof mountList>>['wrapper']) => w.findAll('[data-test=guest-card]').map((c) => c.text());
const filterButton = (w: Awaited<ReturnType<typeof mountList>>['wrapper'], label: string) =>
    w.findAll('button').find((b) => b.text() === label)!;

beforeEach(() => {
    pendingConfirm.value = null;
});

describe('GuestListView', () => {
    it('defaults to "Gültig": no expired guests; sorted, with pills', async () => {
        const { wrapper } = await mountList();
        const cards = names(wrapper);
        expect(cards.some((c) => c.includes('old-1'))).toBe(false);
        expect(cards[0]).toContain('active-1');
        expect(cards[0]).toContain('Aktiv bis 18.11., 22:00');
        expect(cards[1]).toContain('perm-1');
        expect(cards[2]).toContain('soon-1');
        expect(cards[2]).toContain('Ab 20.12., 09:00 · bis 05.01.2027, 17:00');
        expect(filterButton(wrapper, 'Gültig').attributes('aria-pressed')).toBe('true');
    });

    it('filters: Abgelaufen, Dauerzugänge, Jetzt aktiv, Alle', async () => {
        const { wrapper } = await mountList();
        await filterButton(wrapper, 'Abgelaufen').trigger('click');
        expect(names(wrapper).filter((c) => !c.includes('Fehlerhafter'))).toEqual([expect.stringContaining('Abgelaufen am 10.11.2025, 18:00')]);
        await filterButton(wrapper, 'Dauerzugänge').trigger('click');
        expect(names(wrapper)[0]).toContain('perm-1');
        await filterButton(wrapper, 'Jetzt aktiv').trigger('click');
        expect(names(wrapper).filter((c) => !c.includes('Fehlerhafter'))).toHaveLength(2);
        await filterButton(wrapper, 'Alle').trigger('click');
        expect(names(wrapper)).toHaveLength(5);
    });

    it('permanent pill is the orange (warning) variant', async () => {
        const { wrapper } = await mountList();
        const perm = wrapper.findAll('[data-test=guest-card]').find((c) => c.text().includes('perm-1'))!;
        expect(perm.find('.ceu-pill').classes()).toContain('ceu-pill--warning');
        expect(perm.text()).toContain('Dauerzugang · seit 01.03.2025');
    });

    it('second line: VLAN name and id, note in quotes; id only when unknown', async () => {
        const { wrapper } = await mountList();
        const cards = names(wrapper);
        expect(cards[0]).toContain('VLAN Gäste (20) · „Beamer“');
        expect(cards[1]).toContain('VLAN 99');
        expect(cards[1]).not.toContain('(99)');
        expect(cards[2]).not.toContain('VLAN');
    });

    it('a faulty entry renders a card with Löschen and does not crash', async () => {
        const { wrapper, deleteGuest } = await mountList();
        const card = wrapper.findAll('[data-test=guest-card]').find((c) => c.text().includes('Fehlerhafter Eintrag (ID'))!;
        expect(card.text()).toMatch(/Fehlerhafter Eintrag \(ID \d+\)/);
        expect(card.text()).not.toContain('Bearbeiten');
        await card.findAll('button').find((b) => b.text() === 'Löschen')!.trigger('click');
        expect(pendingConfirm.value).not.toBeNull();
        answerConfirm({ confirmed: true });
        await flushPromises();
        expect(deleteGuest).toHaveBeenCalledOnce();
        expect(wrapper.text()).not.toContain('Fehlerhafter Eintrag');
    });

    it('delete asks first and deletes only on confirm', async () => {
        const { wrapper, deleteGuest } = await mountList();
        const del = () => wrapper.findAll('[data-test=guest-card]')[0]!.findAll('button').find((b) => b.text() === 'Löschen')!;
        await del().trigger('click');
        expect(pendingConfirm.value?.danger).toBe(true);
        answerConfirm({ confirmed: false });
        await flushPromises();
        expect(deleteGuest).not.toHaveBeenCalled();
        expect(names(wrapper)[0]).toContain('active-1');

        await del().trigger('click');
        answerConfirm({ confirmed: true });
        await flushPromises();
        expect(deleteGuest).toHaveBeenCalledOnce();
        expect(names(wrapper).some((c) => c.includes('active-1'))).toBe(false);
    });

    it('shows an error and keeps the card when deleting fails', async () => {
        const { wrapper, deleteGuest } = await mountList();
        deleteGuest.mockRejectedValueOnce(new Error('boom'));
        await wrapper.findAll('[data-test=guest-card]')[0]!.findAll('button').find((b) => b.text() === 'Löschen')!.trigger('click');
        answerConfirm({ confirmed: true });
        await flushPromises();
        expect(wrapper.text()).toContain('Der Gast konnte nicht gelöscht werden.');
        expect(names(wrapper)[0]).toContain('active-1');
    });

    it('footer note and navigation buttons', async () => {
        const { wrapper, router } = await mountList();
        expect(wrapper.text()).toContain('Neue Gäste und Änderungen gelten nach bis zu 15 Minuten. Ein gelöschter Gast oder ein altes Passwort kommt noch bis zu 30 Minuten ins WLAN; ein verbundenes Gerät bleibt danach meist noch bis zu 4 Stunden online.');
        await wrapper.findAll('button').find((b) => b.text() === '+ Gast anlegen')!.trigger('click');
        await flushPromises();
        expect(router.currentRoute.value.path).toBe('/guests/new');
        await router.push('/guests');
        await wrapper.findAll('[data-test=guest-card]')[0]!.findAll('button').find((b) => b.text() === 'Bearbeiten')!.trigger('click');
        await flushPromises();
        expect(router.currentRoute.value.path).toMatch(/^\/guests\/\d+\/edit$/);
    });

    it('shows an error banner when the list cannot be read', async () => {
        const store = { listGuests: async () => { throw new Error('x'); } };
        const router = createAppRouter(createMemoryHistory());
        const wrapper = mount(GuestListView, {
            global: { plugins: [createAppI18n('de'), router], provide: { [SERVICES_KEY as symbol]: { store, language: 'de' }, [APP_STATE_KEY as symbol]: { settings: ref(null) } } },
        });
        await flushPromises();
        expect(wrapper.text()).toContain('Die Gäste konnten nicht gelesen werden.');
    });

    it('marks every guest whose name is used more than once, until only one is left', async () => {
        const at = ['2026-11-01T00:00:00+01:00', '2026-11-18T22:00:00+01:00'] as const;
        const { wrapper } = await mountList([
            json('guest-a', ...at),
            json('Guest-A ', '2025-01-01T00:00:00+01:00', '2025-01-02T00:00:00+01:00'),
            json('guest-b', ...at),
            '{"username": "guest-c"}',
            json('guest-c', ...at),
        ]);
        const marked = () => wrapper.findAll('[data-test=guest-card]').filter((c) => c.find('[data-test=duplicate]').exists()).map((c) => c.find('.rg-name').text());
        const pills = wrapper.findAll('[data-test=guest-card]').filter((c) => c.text().includes('Name doppelt'));
        expect(pills.map((c) => c.find('.rg-name').text())).toEqual(['guest-a', 'guest-c']);
        expect(marked()).toEqual(['guest-a', 'guest-c', 'Fehlerhafter Eintrag (ID 4)']);
        expect(wrapper.find('[data-test=duplicate]').text()).toContain('kann sich keiner von ihnen anmelden');
        await filterButton(wrapper, 'Alle').trigger('click');
        expect(marked()).toHaveLength(4);

        const faulty = wrapper.findAll('[data-test=guest-card]').at(-1)!;
        await faulty.findAll('button').at(-1)!.trigger('click');
        answerConfirm({ confirmed: true });
        await flushPromises();
        expect(marked().map((n) => n.trim().toLowerCase())).toEqual(['guest-a', 'guest-a']);
    });
});
