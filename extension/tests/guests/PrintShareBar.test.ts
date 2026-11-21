import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';
import { SERVICES_KEY, type Services } from '@/app/services';
import { APP_STATE_KEY, type AppStateHandle } from '@/app/useAppState';
import PrintShareBar from '@/guests/PrintShareBar.vue';
import { createAppI18n } from '@/i18n';
import type { GuestUser } from '@/model/schemas';

const NOW = new Date('2026-11-21T10:00:00+01:00');
const guest = (comment?: string): GuestUser =>
    ({ username: 'gast-1', password: 'pw-1', comment, assignedVlan: 30, valid: { from: new Date('2026-11-16T08:00:00+01:00'), to: new Date('2026-11-18T22:00:00+01:00') } }) as GuestUser;

function mountBar(g: GuestUser, services: Partial<Services> = {}) {
    const settings = ref({ guestSSID: 'Gemeinde-WLAN', slip: { infoText: 'Hilfe' }, allowedVlans: [] });
    const handle = { settings } as unknown as AppStateHandle;
    return mount(PrintShareBar, {
        props: { guest: g },
        attachTo: document.body,
        global: {
            plugins: [createAppI18n('de')],
            provide: { [SERVICES_KEY as symbol]: { now: () => NOW, ...services }, [APP_STATE_KEY as symbol]: handle },
        },
    });
}
const button = (w: ReturnType<typeof mountBar>, label: string) => w.findAll('button').find((b) => b.text() === label)!;

afterEach(() => {
    document.body.innerHTML = '';
    document.body.className = '';
});

describe('PrintShareBar', () => {
    it('hides the note toggle without a note, shows it (off) with one', () => {
        expect(mountBar(guest()).find('[role=switch]').exists()).toBe(false);
        const w = mountBar(guest('Band'));
        expect(w.find('[role=switch]').attributes('aria-checked')).toBe('false');
        expect(w.text()).toContain('Notiz mitdrucken / mitschicken');
    });

    it('prints the slip into a body container without VLAN, with the note only when toggled', async () => {
        let seen = '';
        const print = vi.fn(() => {
            seen = document.body.querySelector('.print-slip')?.textContent ?? '';
        });
        const w = mountBar(guest('Band'), { print });
        await button(w, 'Zettel drucken').trigger('click');
        await flushPromises();
        expect(print).toHaveBeenCalledOnce();
        expect(seen).toContain('gast-1');
        expect(seen).toContain('Gemeinde-WLAN');
        expect(seen).toContain('Hilfe');
        expect(seen).toContain('16.11.2026, 08:00 bis 18.11.2026, 22:00');
        expect(seen).not.toContain('Band');
        expect(seen).not.toMatch(/vlan/i);
        // Phones return from print() before rendering: the slip stays until `afterprint`.
        expect(document.body.querySelector('.print-slip')).not.toBeNull();
        expect(document.body.classList.contains('ctr-printing')).toBe(true);
        window.dispatchEvent(new Event('afterprint'));
        await flushPromises();
        expect(document.body.querySelector('.print-slip')).toBeNull();
        expect(document.body.classList.contains('ctr-printing')).toBe(false);

        await w.find('[role=switch]').trigger('click');
        await button(w, 'Zettel drucken').trigger('click');
        await flushPromises();
        expect(seen).toContain('Band');
    });

    it('ends the print after 60 s without `afterprint`', async () => {
        vi.useFakeTimers();
        try {
            const w = mountBar(guest(), { print: vi.fn() });
            await button(w, 'Zettel drucken').trigger('click');
            await flushPromises();
            vi.advanceTimersByTime(59_000);
            await flushPromises();
            expect(document.body.querySelector('.print-slip')).not.toBeNull();
            vi.advanceTimersByTime(1_000);
            await flushPromises();
            expect(document.body.querySelector('.print-slip')).toBeNull();
            expect(document.body.classList.contains('ctr-printing')).toBe(false);
        } finally {
            vi.useRealTimers();
        }
    });

    it('shares the text, with the note when toggled, and shows a status', async () => {
        const share = vi.fn().mockResolvedValue(undefined);
        const w = mountBar(guest('Band'), { share: { share } });
        await w.find('[role=switch]').trigger('click');
        await button(w, 'Teilen').trigger('click');
        await flushPromises();
        expect(share.mock.calls[0]![0].text).toContain('Notiz: Band');
        expect(w.text()).toContain('Geteilt.');
    });

    it('says nothing when the share is cancelled', async () => {
        const share = vi.fn().mockRejectedValue(new DOMException('x', 'AbortError'));
        const w = mountBar(guest(), { share: { share } });
        await button(w, 'Teilen').trigger('click');
        await flushPromises();
        expect(w.text()).not.toContain('Geteilt.');
        expect(w.find('textarea').exists()).toBe(false);
    });

    it('copies, and falls back to a read-only textarea without clipboard', async () => {
        const writeText = vi.fn().mockResolvedValue(undefined);
        const w = mountBar(guest(), { share: { writeText } });
        await button(w, 'Text kopieren').trigger('click');
        await flushPromises();
        expect(writeText).toHaveBeenCalled();
        expect(w.text()).toContain('Text kopiert.');

        const m = mountBar(guest(), { share: {} });
        await button(m, 'Text kopieren').trigger('click');
        await flushPromises();
        const ta = m.find('textarea');
        expect(ta.attributes('readonly')).toBeDefined();
        expect((ta.element as HTMLTextAreaElement).value).toContain('Passwort: pw-1');
    });

    it('has no WhatsApp link', () => {
        expect(mountBar(guest('x')).html()).not.toMatch(/wa\.me|whatsapp/i);
    });
});
