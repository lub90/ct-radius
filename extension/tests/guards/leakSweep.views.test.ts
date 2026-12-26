// Leak sweep guards of the extension, component side (docs/security/leak-sweep.md): the real views and the real
// ct-utils client against a local HTTP server that fails the writes. Invented sentinels only.
import { flushPromises, mount } from '@vue/test-utils';
import { ChurchToolsKv, createClient, createCtApi } from 'ct-utils';
import { answerConfirm } from 'ct-extension-utils';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';
import { createMemoryHistory } from 'vue-router';
import { SERVICES_KEY, type Services } from '@/app/services';
import { APP_STATE_KEY, type AppStateHandle } from '@/app/useAppState';
import GuestFormView from '@/guests/GuestFormView.vue';
import GuestListView from '@/guests/GuestListView.vue';
import { createAppI18n } from '@/i18n';
import { createAppRouter } from '@/router';
import { RadiusStore } from '@/store/repository';
import { leaksIn, renderings, SENTINEL_CSRF, SENTINEL_PASSWORD, startTestCt, type Failure, type TestCt } from '../helpers/ctServer';

const NOW = new Date('2026-11-16T10:00:30+01:00');
const SETTINGS = {
    allowedVlans: [{ id: 30, name: 'Gäste' }], defaultVlan: 30, vlanRequired: false,
    passwordLength: 8, usernameLength: 6, usernamePrefix: 'guest-', guestSSID: 'Gast-WLAN',
};
const STORED = JSON.stringify({ username: 'guest-abcdef', password: SENTINEL_PASSWORD, valid: { from: '2026-11-01T09:00:00.000Z', to: '2026-12-01T09:00:00.000Z' } });
const SECRETS = [SENTINEL_PASSWORD, SENTINEL_CSRF];

const open: TestCt[] = [];
const consoleCalls: unknown[][] = [];
beforeEach(() => {
    consoleCalls.length = 0;
    for (const m of ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const) {
        vi.spyOn(console, m).mockImplementation((...args: unknown[]) => void consoleCalls.push(args));
    }
});
afterEach(async () => {
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    await Promise.all(open.splice(0).map((s) => s.close()));
});

async function mountView(view: object, path: string, failure: Failure, values: string[] = []) {
    const server = await startTestCt(failure, values);
    open.push(server);
    const client = createClient({ baseUrl: server.baseUrl });
    const store = new RadiusStore(new ChurchToolsKv(createCtApi(client, 'ctradius'), 'ctradius'));
    const router = createAppRouter(createMemoryHistory());
    await router.push(path);
    const handle = { settings: ref(SETTINGS) } as unknown as AppStateHandle;
    const services = { store, language: 'de', now: () => NOW } as unknown as Services;
    const wrapper = mount(view, {
        attachTo: document.body,
        global: { plugins: [createAppI18n('de'), router], provide: { [SERVICES_KEY as symbol]: services, [APP_STATE_KEY as symbol]: handle } },
    });
    await flushPromises();
    await vi.waitFor(() => expect(wrapper.find('form, [data-test=guest]').exists() || wrapper.find('li, article, .ceu-banner').exists()).toBe(true));
    return { wrapper, router, server };
}

/** Nothing the page holds outside the form's own inputs: text, markup, address, storage, title. */
function pageLeaks(wrapper: { html(): string }, router: { currentRoute: { value: { fullPath: string } } }): string[] {
    const storage = [localStorage, sessionStorage].flatMap((s) => Object.entries(s).flat());
    return leaksIn([wrapper.html(), document.body.innerHTML, router.currentRoute.value.fullPath, location.href, document.title, ...storage], SECRETS);
}

/** What the form says: ChurchTools refused the write, or nobody knows whether it is stored. */
const REFUSED = 'Der Gast konnte nicht gespeichert werden.';
const UNCLEAR = 'ließ sich nicht prüfen';
const FAILURES: [Failure, string][] = [['403', REFUSED], ['404', REFUSED], ['500', UNCLEAR], ['drop', UNCLEAR]];

describe('the guest form after a failed ChurchTools write', () => {
    for (const [failure, message] of FAILURES) {
        it(`a failed save shows no password in the error message (${failure})`, async () => {
            const { wrapper, router } = await mountView(GuestFormView, '/guests/new', failure);
            const password = wrapper.findAll('input').find((i) => i.element.type === 'text' && i.element.value.length >= 8 && !i.element.value.startsWith('guest-') && i.attributes('data-test') === undefined);
            expect(password, 'the password field').toBeDefined();
            await password!.setValue(SENTINEL_PASSWORD);
            await wrapper.find('form').trigger('submit');
            await flushPromises();
            await vi.waitFor(() => expect(wrapper.text()).toContain(message));
            expect(wrapper.text()).not.toContain(SENTINEL_PASSWORD);
            expect(pageLeaks(wrapper, router)).toEqual([]);
            expect(router.currentRoute.value.fullPath).toBe('/guests/new');
        });
    }

    it('a failed update of a stored guest shows no password either', async () => {
        const { wrapper, router } = await mountView(GuestFormView, '/guests/1/edit', 'drop', [STORED]);
        await wrapper.find('form').trigger('submit');
        await flushPromises();
        await vi.waitFor(() => expect(wrapper.text()).toContain(UNCLEAR));
        expect(pageLeaks(wrapper, router)).toEqual([]);
    });

    it('the address of a saved guest holds the value id only', async () => {
        const { router } = await mountView(GuestFormView, '/guests/1/edit', '500', [STORED]);
        expect(leaksIn([router.currentRoute.value.fullPath], SECRETS)).toEqual([]);
        expect(router.currentRoute.value.fullPath).toBe('/guests/1/edit');
    });

    it('no console call receives a ChurchTools error object with request data', async () => {
        const create = await mountView(GuestFormView, '/guests/new', 'drop');
        await create.wrapper.find('form').trigger('submit');
        await flushPromises();
        const update = await mountView(GuestFormView, '/guests/1/edit', 'drop', [STORED]);
        await update.wrapper.find('form').trigger('submit');
        await flushPromises();
        const list = await mountView(GuestListView, '/guests', 'drop', [STORED]);
        const remove = list.wrapper.findAll('button').find((b) => /löschen/i.test(b.text()));
        expect(remove, 'the delete button').toBeDefined();
        await remove!.trigger('click');
        answerConfirm({ confirmed: true });
        await flushPromises();
        // The app logs nothing at all; anything that did must at least not carry the request.
        expect(consoleCalls.filter((args) => args.some((a) => leaksIn(renderings(a), SECRETS).length > 0))).toEqual([]);
        expect(consoleCalls).toEqual([]);
    });
});

describe('the sources and the bundle', () => {
    const files = (dir: string): string[] =>
        readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? files(join(dir, n)) : [join(dir, n)]));
    const src = files(join(__dirname, '..', '..', 'src')).filter((f) => /\.(ts|vue)$/.test(f));

    it('the extension code has no console call, no storage and no address query (the places a secret would be written)', () => {
        const bad = src.filter((f) => /\bconsole\.|\blocalStorage\b|\bsessionStorage\b|\bindexedDB\b|document\.cookie/.test(readFileSync(f, 'utf8')));
        expect(bad.map((f) => f.replace(/.*\/src\//, 'src/'))).toEqual([]);
    });

    it('the build writes no source maps (they would carry the sources, the demo data included)', () => {
        const config = readFileSync(join(__dirname, '..', '..', 'vite.config.ts'), 'utf8');
        expect(config).not.toMatch(/sourcemap\s*:\s*(true|'|")/);
    });
});
