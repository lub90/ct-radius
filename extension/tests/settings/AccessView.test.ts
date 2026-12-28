import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { MemoryKv, type CtApi, type PermissionChange } from 'ct-utils';
import { answerConfirm, pendingConfirm } from 'ct-extension-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';
import { createMemoryHistory } from 'vue-router';
import { SERVICES_KEY, type Services } from '@/app/services';
import { APP_STATE_KEY, type AppStateHandle } from '@/app/useAppState';
import { createAppI18n } from '@/i18n';
import type { Access } from '@/model/schemas';
import { createAppRouter } from '@/router';
import AccessView from '@/settings/AccessView.vue';
import { RadiusStore } from '@/store/repository';
import { ACCESS, NO_API_USER, OPERATOR, OTHER, auth, granted, instance } from '../setup/rights-fixture';

const BASE_URL = 'https://ct.example.org';
/** Without the bidi isolates around ChurchTools names in sentences. */
const plain = (text: string | undefined) => (text ?? '').replace(/[\u2068\u2069]/g, '');

async function setup(opts: { operator?: boolean; access?: Access; prepare?: (ct: ReturnType<typeof instance>) => Promise<void> } = {}) {
    const ct = instance({ viewAllGroups: true });
    await granted(ct);
    await opts.prepare?.(ct);
    const access = opts.access ?? ACCESS;
    const store = new RadiusStore(new MemoryKv({ settings: [], access: [], guests: [] }));
    await store.saveAccess({ groups: access.groups, ...(access.apiUser ? { apiUser: access.apiUser } : {}) }, null);
    const router = createAppRouter(createMemoryHistory());
    await router.push('/settings/access');
    const reload = vi.fn(async () => {});
    const handle = {
        operator: ref(opts.operator ?? false),
        role: ref('admin'),
        categoryIds: ref({ settings: 1, access: 2, guests: 3 }),
        settings: ref(null),
        reload,
    } as unknown as AppStateHandle;
    const services = { ct, store, language: 'de', ctBaseUrl: BASE_URL } as unknown as Services;
    const wrapper = mount(AccessView, {
        global: { plugins: [createAppI18n('de'), router], provide: { [SERVICES_KEY as symbol]: services, [APP_STATE_KEY as symbol]: handle } },
    });
    await flushPromises();
    return { wrapper, ct, store, reload };
}
const button = (w: VueWrapper, text: string) => w.findAll('button').find((b) => b.text() === text);
const buttons = (w: VueWrapper, text: string) => w.findAll('button').filter((b) => b.text() === text);
const spyApply = (ct: CtApi) => {
    const sent: PermissionChange[][] = [];
    const apply = ct.applyPermissions.bind(ct);
    vi.spyOn(ct, 'applyPermissions').mockImplementation(async (c) => {
        sent.push(c);
        return apply(c);
    });
    return sent;
};
const readAccess = async (store: RadiusStore) => {
    const r = await store.readAccess();
    if (r.state !== 'ok') throw new Error(r.state);
    return r.value;
};

beforeEach(() => {
    pendingConfirm.value = null;
});

describe('AccessView', () => {
    it('shows both group cards, the API user and the warning banner', async () => {
        const { wrapper } = await setup();
        const admins = wrapper.find('[data-test=group-admins]');
        expect(admins.text()).toContain('Admins');
        expect(admins.text()).toContain('Gruppe „WLAN Admins“ · 2 Mitglieder');
        expect(admins.text()).toContain('Mitglieder verwaltest du in ChurchTools.');
        const link = admins.find('a');
        expect(link.text()).toBe('In ChurchTools öffnen ↗');
        expect(link.attributes('href')).toBe(`${BASE_URL}/groups/10`);
        const managers = wrapper.find('[data-test=group-guestManagers]');
        expect(managers.text()).toContain('WLAN-Verwalter');
        expect(managers.text()).toContain('1 Mitglied');
        expect(managers.find('a').attributes('href')).toBe(`${BASE_URL}/groups/11`);
        // The API user (person 9) is in no group an admin sees: shown by ID.
        expect(wrapper.find('[data-test=api-user]').text()).toContain('Person 9');
        expect(wrapper.text()).toContain('Wer die Mitglieder der Admin-Gruppe ändern kann, entscheidet, wer den WLAN-Zugang verwaltet.');
    });

    it('admins who are no operator get no actions and no rights check', async () => {
        let definitions: ReturnType<typeof vi.fn> | undefined;
        const { wrapper } = await setup({
            prepare: async (c) => {
                // An extra right that the operator could revoke.
                await c.applyPermissions([{ domainType: 'group_role', domainId: 120, operation: 'save', authId: auth('ctradius:edit custom data'), dataId: [1] }]);
                definitions = vi.spyOn(c, 'permissionDefinitions') as unknown as ReturnType<typeof vi.fn>;
            },
        });
        for (const text of ['Gruppe ändern', 'Reparieren', 'Recht entziehen', 'Rechte prüfen']) expect(button(wrapper, text)).toBeUndefined();
        expect(wrapper.text()).toContain('Die Rechteprüfung kann nur ein ChurchTools-Admin ausführen.');
        expect(definitions).not.toHaveBeenCalled();
    });

    it('operator: the API user by name, the check result, and "Gruppe ändern" on both cards', async () => {
        const { wrapper } = await setup({ operator: true });
        expect(wrapper.find('[data-test=api-user]').text()).toContain('P9 X');
        expect(wrapper.find('[data-test=rights-check]').text()).toContain('Alles wie vorgesehen');
        expect(buttons(wrapper, 'Gruppe ändern')).toHaveLength(2);
        expect(button(wrapper, 'Reparieren')).toBeUndefined();
    });

    it('"Reparieren" sends only save changes and checks again', async () => {
        const { wrapper, ct } = await setup({
            operator: true,
            prepare: (c) => c.applyPermissions([{ domainType: 'group_role', domainId: 110, operation: 'delete', authId: auth('ctradius:delete custom data'), dataId: [3] }]),
        });
        expect(wrapper.find('[data-test=rights-check]').text()).toContain('Fehlt');
        const sent = spyApply(ct);
        await button(wrapper, 'Reparieren')!.trigger('click');
        await flushPromises();
        answerConfirm({ confirmed: true });
        await flushPromises();
        expect(sent).toHaveLength(1);
        expect(sent[0]!.every((c) => c.operation === 'save')).toBe(true);
        expect(wrapper.find('[data-test=rights-check]').text()).toContain('Alles wie vorgesehen');
    });

    it('"Reparieren" names the recipient and the missing rights first; declining grants nothing', async () => {
        const { wrapper, ct } = await setup({
            operator: true,
            prepare: (c) => c.applyPermissions([{ domainType: 'group_role', domainId: 110, operation: 'delete', authId: auth('ctradius:delete custom data'), dataId: [3] }]),
        });
        const sent = spyApply(ct);
        await button(wrapper, 'Reparieren')!.trigger('click');
        await flushPromises();
        expect(pendingConfirm.value?.subject).toEqual({ name: 'WLAN-Verwalter', detail: 'ID 11 · 1 Mitglied' });
        expect(plain(pendingConfirm.value?.text)).toContain('ctradius:delete custom data auf „guests“');
        expect(plain(pendingConfirm.value?.text)).not.toContain('create custom data');
        answerConfirm({ confirmed: false });
        await flushPromises();
        expect(pendingConfirm.value).toBeNull();
        expect(sent).toEqual([]);
        expect(button(wrapper, 'Reparieren')!.attributes('disabled')).toBeUndefined();
    });

    it('"Reparieren" grants nothing when access changed since the check', async () => {
        const { wrapper, ct, store } = await setup({
            operator: true,
            prepare: (c) => c.applyPermissions([{ domainType: 'group_role', domainId: 110, operation: 'delete', authId: auth('ctradius:delete custom data'), dataId: [3] }]),
        });
        const sent = spyApply(ct);
        await button(wrapper, 'Reparieren')!.trigger('click');
        await flushPromises();
        const { groups, revision } = await readAccess(store);
        await store.saveAccess({ groups: { ...groups, guestManagers: { groupId: OTHER } } }, revision);
        answerConfirm({ confirmed: true });
        await flushPromises();
        expect(sent).toEqual([]);
        expect(wrapper.find('[data-test=notice]').text()).toContain('inzwischen geändert');
        expect(wrapper.find('[data-test=group-guestManagers]').text()).toContain('Technik');
    });

    const withoutDelete = (c: CtApi) => c.applyPermissions([{ domainType: 'group_role', domainId: 110, operation: 'delete', authId: auth('ctradius:delete custom data'), dataId: [3] }]);

    it('"Reparieren" grants nothing when access was swapped by hand with the same revision', async () => {
        const { wrapper, ct, store } = await setup({ operator: true, prepare: withoutDelete });
        const sent = spyApply(ct);
        await button(wrapper, 'Reparieren')!.trigger('click');
        await flushPromises();
        const value = await readAccess(store);
        vi.spyOn(store, 'readAccess').mockResolvedValue({ state: 'ok', value: { ...value, groups: { ...value.groups, guestManagers: { groupId: OTHER } } } } as Awaited<ReturnType<RadiusStore['readAccess']>>);
        answerConfirm({ confirmed: true });
        await flushPromises();
        expect(sent).toEqual([]);
        expect(wrapper.find('[data-test=notice]').text()).toContain('inzwischen geändert');
    });

    it('"Reparieren" grants nothing when the recipient can’t be read', async () => {
        const { wrapper, ct } = await setup({ operator: true, prepare: withoutDelete });
        const sent = spyApply(ct);
        vi.spyOn(ct, 'group').mockRejectedValue(new Error('offline'));
        await button(wrapper, 'Reparieren')!.trigger('click');
        await flushPromises();
        expect(pendingConfirm.value).toBeNull();
        expect(sent).toEqual([]);
        expect(wrapper.find('[data-test=notice]').text()).toBe('Wer die Rechte bekommen soll, konnte nicht gelesen werden. Es wurde nichts vergeben. Bitte versuche es noch einmal.');
        expect(button(wrapper, 'Reparieren')!.attributes('disabled')).toBeUndefined();
    });

    it('"Reparieren" of the admins’ right on the managers group names that group with its ID', async () => {
        const view = auth('churchgroup:view group');
        const { wrapper, ct } = await setup({
            operator: true,
            prepare: (c) => c.applyPermissions([100, 101].map((domainId) => ({ domainType: 'group_role' as const, domainId, operation: 'delete' as const, authId: view, dataId: [11] }))),
        });
        const sent = spyApply(ct);
        await button(wrapper, 'Reparieren')!.trigger('click');
        await flushPromises();
        expect(pendingConfirm.value?.subject).toEqual({ name: 'WLAN Admins', detail: 'ID 10 · 2 Mitglieder' });
        expect(plain(pendingConfirm.value?.text)).toContain('Admins: churchgroup:view group auf die WLAN-Verwalter-Gruppe „WLAN-Verwalter“ (ID 11). Prüfe');
        answerConfirm({ confirmed: true });
        await flushPromises();
        expect(pendingConfirm.value).toBeNull();
        expect(sent.flat().map((c) => [c.domainId, c.authId, c.dataId])).toEqual([[100, view, [11]], [101, view, [11]]]);
    });

    it('"Reparieren" without an API user in access asks about the groups only and grants no person anything', async () => {
        const { wrapper, ct } = await setup({ operator: true, access: NO_API_USER, prepare: withoutDelete });
        const sent = spyApply(ct);
        await button(wrapper, 'Reparieren')!.trigger('click');
        await flushPromises();
        expect(pendingConfirm.value?.title).toBe('Rechte vergeben? (1 von 1)');
        answerConfirm({ confirmed: true });
        await flushPromises();
        expect(pendingConfirm.value).toBeNull();
        expect(sent.flat().map((c) => c.domainType)).toEqual(['group_role']);
    });

    describe('"Reparieren" with rights missing for all three', () => {
        const start = async () => {
            const view = auth('ctradius:view custom data');
            const s = await setup({
                operator: true,
                prepare: (c) => c.applyPermissions([
                    ...[100, 101, 110].map((domainId) => ({ domainType: 'group_role' as const, domainId, operation: 'delete' as const, authId: view, dataId: [3] })),
                    { domainType: 'person', domainId: 9, operation: 'delete', authId: view, dataId: [3] },
                ]),
            });
            const sent = spyApply(s.ct);
            await button(s.wrapper, 'Reparieren')!.trigger('click');
            await flushPromises();
            return { ...s, sent };
        };

        it('asks about each and grants only after the last yes', async () => {
            const { sent } = await start();
            const asked: [string, string][] = [];
            while (pendingConfirm.value) {
                expect(sent).toEqual([]);
                asked.push([pendingConfirm.value.title, pendingConfirm.value.subject!.name]);
                answerConfirm({ confirmed: true });
                await flushPromises();
            }
            expect(asked).toEqual([
                ['Rechte vergeben? (1 von 3)', 'WLAN Admins'], ['Rechte vergeben? (2 von 3)', 'WLAN-Verwalter'], ['Rechte vergeben? (3 von 3)', 'P9 X'],
            ]);
            expect(sent.flat().map((c) => `${c.operation} ${c.domainType} ${c.domainId}`).sort()).toEqual(
                ['save group_role 100', 'save group_role 101', 'save group_role 110', 'save person 9'],
            );
        });

        it('a no to the second one grants nothing to anybody', async () => {
            const { sent } = await start();
            answerConfirm({ confirmed: true });
            await flushPromises();
            answerConfirm({ confirmed: false });
            await flushPromises();
            expect(pendingConfirm.value).toBeNull();
            expect(sent).toEqual([]);
        });
    });

    it('"Reparieren" grants nothing when access can no longer be used', async () => {
        const { wrapper, ct, store } = await setup({ operator: true, prepare: withoutDelete });
        const sent = spyApply(ct);
        await button(wrapper, 'Reparieren')!.trigger('click');
        await flushPromises();
        vi.spyOn(store, 'readAccess').mockResolvedValue({ state: 'missing' });
        answerConfirm({ confirmed: true });
        await flushPromises();
        expect(sent).toEqual([]);
        expect(wrapper.text()).toContain('Der Zugriff konnte nicht gelesen werden.');
    });

    it('leaving the page while "Reparieren" asks: a late yes grants nothing', async () => {
        const { wrapper, ct } = await setup({ operator: true, prepare: withoutDelete });
        const sent = spyApply(ct);
        await button(wrapper, 'Reparieren')!.trigger('click');
        await flushPromises();
        expect(pendingConfirm.value).not.toBeNull();
        wrapper.unmount();
        answerConfirm({ confirmed: true });
        await flushPromises();
        expect(sent).toEqual([]);
    });

    it('leaving the page while the names load: no dialog opens later', async () => {
        const { wrapper, ct } = await setup({ operator: true, prepare: withoutDelete });
        let release = () => {};
        const group = ct.group.bind(ct);
        vi.spyOn(ct, 'group').mockImplementation(async (id) => {
            await new Promise<void>((resolve) => (release = resolve));
            return group(id);
        });
        await button(wrapper, 'Reparieren')!.trigger('click');
        await flushPromises();
        expect(ct.group).toHaveBeenCalled();
        wrapper.unmount();
        release();
        await flushPromises();
        expect(pendingConfirm.value).toBeNull();
    });

    it('"Reparieren" that ChurchTools refuses says so and can be tried again', async () => {
        const { wrapper, ct } = await setup({ operator: true, prepare: withoutDelete });
        vi.spyOn(ct, 'applyPermissions').mockRejectedValue(new Error('network'));
        await button(wrapper, 'Reparieren')!.trigger('click');
        await flushPromises();
        answerConfirm({ confirmed: true });
        await flushPromises();
        expect(wrapper.find('[data-test=notice]').text()).toBe('Reparieren hat nicht geklappt. Bitte versuche es noch einmal.');
        expect(button(wrapper, 'Reparieren')!.attributes('disabled')).toBeUndefined();
    });

    it('"Recht entziehen" asks first, naming holder and right; only a confirm revokes, then the check runs again', async () => {
        const edit = auth('ctradius:edit custom data');
        const { wrapper, ct } = await setup({
            operator: true,
            prepare: (c) => c.applyPermissions([{ domainType: 'group_role', domainId: 120, operation: 'save', authId: edit, dataId: [1] }]),
        });
        const check = plain(wrapper.find('[data-test=rights-check]').text());
        expect(check).toContain('Zusätzlich: Technik (Leiter) hat ctradius:edit custom data auf „settings“.');
        const sent = spyApply(ct);
        await button(wrapper, 'Recht entziehen')!.trigger('click');
        expect(pendingConfirm.value?.danger).toBe(true);
        expect(pendingConfirm.value?.subject?.name).toContain('Technik (Leiter)');
        expect(plain(pendingConfirm.value?.text)).toBe('Technik (Leiter) verliert ctradius:edit custom data auf „settings“. Sonst ändert sich nichts.');
        answerConfirm({ confirmed: false });
        await flushPromises();
        expect(sent).toEqual([]);

        await button(wrapper, 'Recht entziehen')!.trigger('click');
        answerConfirm({ confirmed: true });
        await flushPromises();
        expect(sent).toEqual([[{ domainType: 'group_role', domainId: 120, operation: 'delete', authId: edit, dataId: [1] }]]);
        expect(await ct.domainPermissions('group_role', 120)).toEqual([]);
        expect(wrapper.find('[data-test=rights-check]').text()).toContain('Alles wie vorgesehen');
    });

    it('a right revoked meanwhile: "bereits erledigt", and the check is reloaded', async () => {
        const edit = auth('ctradius:edit custom data');
        const { wrapper, ct } = await setup({
            operator: true,
            prepare: (c) => c.applyPermissions([{ domainType: 'group_role', domainId: 120, operation: 'save', authId: edit, dataId: [1] }]),
        });
        await ct.applyPermissions([{ domainType: 'group_role', domainId: 120, operation: 'delete', authId: edit, dataId: [1] }]);
        await button(wrapper, 'Recht entziehen')!.trigger('click');
        answerConfirm({ confirmed: true });
        await flushPromises();
        expect(wrapper.text()).toContain('Bereits erledigt, Prüfung wird neu geladen.');
        expect(wrapper.find('[data-test=rights-check]').text()).toContain('Alles wie vorgesehen');
    });

    it('ruling R10: without an API user in access, a person’s extra right gets no revoke button, only the hint', async () => {
        const grant = (c: CtApi) => c.applyPermissions([{ domainType: 'person', domainId: 4, operation: 'save', authId: auth('ctradius:edit custom data'), dataId: [1] }]);
        const without = await setup({ operator: true, access: NO_API_USER, prepare: grant });
        const check = plain(without.wrapper.find('[data-test=rights-check]').text());
        expect(check).toContain('P4 X hat ctradius:edit custom data');
        expect(button(without.wrapper, 'Recht entziehen')).toBeUndefined();
        expect(check).toContain('Das kannst du nur in ChurchTools ändern.');
        const withUser = await setup({ operator: true, prepare: grant });
        expect(button(withUser.wrapper, 'Recht entziehen')).toBeDefined();
    });

    it('labels a grant on all categories (-1) and holders that couldn’t be read', async () => {
        const { wrapper } = await setup({
            operator: true,
            prepare: async (c) => {
                await c.applyPermissions([{ domainType: 'group_role', domainId: 120, operation: 'save', authId: auth('ctradius:delete custom data'), dataId: [-1] }]);
                const holders = c.permissionHolders.bind(c);
                vi.spyOn(c, 'permissionHolders').mockImplementation(async (authId, dataId) => {
                    if (authId === auth('ctradius:view custom data') && dataId === 2) throw new Error('network');
                    return holders(authId, dataId);
                });
            },
        });
        const check = plain(wrapper.find('[data-test=rights-check]').text());
        expect(check).toContain('Technik (Leiter) hat ctradius:delete custom data auf alle Kategorien');
        expect(check).toContain('Wer ctradius:view custom data auf „access“ hat, konnte nicht gelesen werden');
    });

    it('"Gruppe ändern" to an existing group: looks it up, asks, changes access and reloads the app', async () => {
        const { wrapper, store, reload } = await setup({ operator: true });
        const card = () => wrapper.find('[data-test=group-admins]');
        await card().findAll('button').find((b) => b.text() === 'Gruppe ändern')!.trigger('click');
        await card().find('input[type=radio][value=existing]').setValue(true);
        await card().find('[data-test=group-id]').setValue(String(OTHER));
        await card().find('[data-test=lookup]').trigger('click');
        await flushPromises();
        expect(card().text()).toContain('Gruppe „Technik“ · 1 Mitglied');
        await card().find('[data-test=change-submit]').trigger('click');
        expect(plain(pendingConfirm.value?.text)).toContain('alte Gruppe „WLAN Admins“');
        answerConfirm({ confirmed: true });
        await flushPromises();
        expect((await readAccess(store)).groups.admins.groupId).toBe(OTHER);
        expect(reload).toHaveBeenCalled();
        expect(wrapper.text()).toContain('Die Gruppe wurde geändert.');
        expect(wrapper.find('[data-test=group-admins]').text()).toContain('Gruppe „Technik“');
    });

    it('a group change that stops after saving says what is left and finishes with "Fortsetzen"', async () => {
        const { wrapper, ct, store } = await setup({ operator: true });
        const apply = ct.applyPermissions.bind(ct);
        let fail = true;
        vi.spyOn(ct, 'applyPermissions').mockImplementation(async (c) => {
            if (fail && c.some((x) => x.operation === 'delete')) throw new Error('network');
            return apply(c);
        });
        const card = () => wrapper.find('[data-test=group-admins]');
        await card().findAll('button').find((b) => b.text() === 'Gruppe ändern')!.trigger('click');
        await card().find('input[type=radio][value=existing]').setValue(true);
        await card().find('[data-test=group-id]').setValue(String(OTHER));
        await card().find('[data-test=lookup]').trigger('click');
        await flushPromises();
        await card().find('[data-test=change-submit]').trigger('click');
        answerConfirm({ confirmed: true });
        await flushPromises();
        expect((await readAccess(store)).groups.admins.groupId).toBe(OTHER);
        expect(plain(card().text())).toContain('Der alten Gruppe „WLAN Admins“ konnten die Rechte noch nicht entzogen werden.');
        fail = false;
        await card().findAll('button').find((b) => b.text() === 'Fortsetzen')!.trigger('click');
        await flushPromises();
        expect(await ct.domainPermissions('group_role', 100)).toEqual([]);
        expect(wrapper.text()).toContain('Die Gruppe wurde geändert.');
    });

    it('a ChurchTools that takes more than one ID during the group change: restored and reported (ruling R11)', async () => {
        const del = auth('ctradius:delete custom data');
        const { wrapper, ct } = await setup({
            operator: true,
            prepare: (c) => c.applyPermissions([{ domainType: 'group_role', domainId: 100, operation: 'save', authId: del, dataId: [1, 3] }]),
        });
        const apply = ct.applyPermissions.bind(ct);
        vi.spyOn(ct, 'applyPermissions').mockImplementation(async (c) => apply(c.map((x) => (x.operation === 'delete' && x.dataId ? { ...x, dataId: [] } : x))));
        const card = () => wrapper.find('[data-test=group-admins]');
        await card().findAll('button').find((b) => b.text() === 'Gruppe ändern')!.trigger('click');
        await card().find('input[type=radio][value=existing]').setValue(true);
        await card().find('[data-test=group-id]').setValue(String(OTHER));
        await card().find('[data-test=lookup]').trigger('click');
        await flushPromises();
        await card().find('[data-test=change-submit]').trigger('click');
        answerConfirm({ confirmed: true });
        await flushPromises();
        // It stops at the first revoke that took more; whatever vanished is back.
        expect(plain(card().text())).toMatch(/ChurchTools hat der alten Gruppe mehr genommen als vorgesehen \(IDs [\d, ]+\); das wurde wieder vergeben\./);
        expect((await ct.domainPermissions('group_role', 100)).find((r) => r.authId === del)?.dataId).toContain(1);
        expect(button(wrapper, 'Fortsetzen')).toBeDefined();
    });

    describe('"Gruppe ändern" keeps to what the question named', () => {
        async function ask(role: 'admins' | 'guestManagers', prepare?: (ct: ReturnType<typeof instance>) => Promise<void>) {
            const s = await setup({ operator: true, ...(prepare ? { prepare } : {}) });
            const card = () => s.wrapper.find(`[data-test=group-${role}]`);
            await card().findAll('button').find((b) => b.text() === 'Gruppe ändern')!.trigger('click');
            await card().find('input[type=radio][value=existing]').setValue(true);
            await card().find('[data-test=group-id]').setValue(String(OTHER));
            await card().find('[data-test=lookup]').trigger('click');
            await flushPromises();
            await card().find('[data-test=change-submit]').trigger('click');
            return { ...s, card };
        }

        it.each([
            ['admins', '„WLAN Admins“ (ID 10)', 'Die neue Gruppe darf außerdem die WLAN-Verwalter-Gruppe „WLAN-Verwalter“ (ID 11) sehen.'],
            ['guestManagers', '„WLAN-Verwalter“ (ID 11)', 'Die Admin-Gruppe „WLAN Admins“ (ID 10) darf danach die neue Gruppe sehen, die alte nicht mehr.'],
        ] as const)('%s: names the new, the old and the other role’s group with their IDs', async (role, old, other) => {
            await ask(role);
            expect(pendingConfirm.value?.subject).toEqual({ name: 'Technik', detail: 'ID 12' });
            expect(plain(pendingConfirm.value?.text)).toContain(old);
            expect(plain(pendingConfirm.value?.text)).toContain(other);
        });

        it.each([
            ['the group itself', { admins: { groupId: 13 }, guestManagers: { groupId: 11 } }],
            ['the other role’s group', { admins: { groupId: 10 }, guestManagers: { groupId: 13 } }],
        ])('%s changed while the question was open: nothing is granted or revoked, and "Abbrechen" shows the current groups', async (_, groups) => {
            const { wrapper, ct, store, card } = await ask('admins');
            const now = await readAccess(store);
            await store.saveAccess({ groups, ...(now.apiUser ? { apiUser: now.apiUser } : {}) }, now.revision);
            const sent = spyApply(ct);
            answerConfirm({ confirmed: true });
            await flushPromises();
            expect(sent).toEqual([]);
            expect((await readAccess(store)).groups).toEqual(groups);
            expect(card().text()).toContain('Jemand hat den Zugriff inzwischen geändert.');
            await button(wrapper, 'Abbrechen')!.trigger('click');
            await flushPromises();
            const hrefs = ['admins', 'guestManagers'].map((r) => wrapper.find(`[data-test=group-${r}] a`).attributes('href'));
            expect(hrefs).toEqual([`${BASE_URL}/groups/${groups.admins.groupId}`, `${BASE_URL}/groups/${groups.guestManagers.groupId}`]);
        });

        it('a new admins group gets the operator, also when the first try stopped before adding them', async () => {
            const { wrapper, ct, store } = await setup({ operator: true });
            const card = () => wrapper.find('[data-test=group-admins]');
            await card().findAll('button').find((b) => b.text() === 'Gruppe ändern')!.trigger('click');
            await card().find('[data-test=group-name]').setValue('Neue Admins');
            vi.spyOn(ct, 'addMember').mockRejectedValueOnce(new Error('network'));
            for (let i = 0; i < 2; i++) {
                await card().find('[data-test=change-submit]').trigger('click');
                answerConfirm({ confirmed: true });
                await flushPromises();
                if (i === 0) expect(plain(card().text())).toContain('Die neue Gruppe „Neue Admins“ ist schon angelegt.');
            }
            const groupId = (await readAccess(store)).groups.admins.groupId;
            expect(ct.memberRoles(groupId).map((m) => m.personId)).toEqual([OPERATOR]);
        });

        it('an existing group that was picked gets no new member', async () => {
            const { ct, store } = await ask('admins');
            const add = vi.spyOn(ct, 'addMember');
            const before = ct.memberRoles(OTHER);
            answerConfirm({ confirmed: true });
            await flushPromises();
            expect((await readAccess(store)).groups.admins.groupId).toBe(OTHER);
            expect(add).not.toHaveBeenCalled();
            expect(ct.memberRoles(OTHER)).toEqual(before);
        });

        it('a new managers group doesn’t get the operator as a member', async () => {
            const { wrapper, ct, store } = await setup({ operator: true });
            const card = wrapper.find('[data-test=group-guestManagers]');
            await card.findAll('button').find((b) => b.text() === 'Gruppe ändern')!.trigger('click');
            await wrapper.find('[data-test=group-guestManagers] [data-test=group-name]').setValue('Neue Verwalter');
            await wrapper.find('[data-test=group-guestManagers] [data-test=change-submit]').trigger('click');
            answerConfirm({ confirmed: true });
            await flushPromises();
            const { groupId } = (await readAccess(store)).groups.guestManagers;
            expect(groupId).not.toBe(ACCESS.groups.guestManagers.groupId);
            expect(ct.memberRoles(groupId)).toEqual([]);
        });

        it('"Abbrechen" with steps left shows the groups as stored', async () => {
            const { wrapper, ct, card } = await ask('admins');
            const apply = ct.applyPermissions.bind(ct);
            vi.spyOn(ct, 'applyPermissions').mockImplementation(async (c) => (c.some((x) => x.operation === 'delete') ? Promise.reject(new Error('network')) : apply(c)));
            answerConfirm({ confirmed: true });
            await flushPromises();
            await button(wrapper, 'Abbrechen')!.trigger('click');
            await flushPromises();
            expect(card().find('a').attributes('href')).toBe(`${BASE_URL}/groups/${OTHER}`);
        });

        it('says which rights the old group still has for all categories', async () => {
            const { wrapper } = await ask('admins', (c) => c.applyPermissions([{ domainType: 'group_role', domainId: 100, operation: 'save', authId: auth('ctradius:edit custom data'), dataId: [-1] }]));
            answerConfirm({ confirmed: true });
            await flushPromises();
            const notice = wrapper.find('[data-test=notice]');
            expect(notice.attributes('role')).toBe('alert');
            expect(plain(notice.text())).toBe(
                'Die Gruppe wurde geändert. Die alte Gruppe „WLAN Admins“ hat für alle Kategorien weiterhin: ctradius:edit custom data. Das wurde von Hand vergeben. Entzieh es ihr unten in der Rechteprüfung oder in ChurchTools.',
            );
        });

        it('a group without a role that could take the rights: says to pick another one', async () => {
            const { ct, card } = await ask('admins');
            const roles = ct.groupRoles.bind(ct);
            vi.spyOn(ct, 'groupRoles').mockImplementation(async (id) => (id === OTHER ? [] : roles(id)));
            answerConfirm({ confirmed: true });
            await flushPromises();
            expect(card().text()).toContain('Diese Gruppe hat keine Rolle, der Rechte gegeben werden können.');
        });
    });
});
