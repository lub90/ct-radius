import { flushPromises, mount } from '@vue/test-utils';
import { MemoryKv, type CtApi } from 'ct-utils';
import { describe, expect, it, vi } from 'vitest';
import { SERVICES_KEY, type Services } from '@/app/services';
import { createAppI18n } from '@/i18n';
import type { SetupContext } from '@/setup/facts';
import ApiUserPage from '@/setup/pages/ApiUserPage.vue';
import GroupPage from '@/setup/pages/GroupPage.vue';
import type { SetupFacts } from '@/setup/plan';
import { writeAccess } from '@/setup/provision/groups';
import { newSession, type SetupSession } from '@/setup/session';
import { RadiusStore } from '@/store/repository';
import { ACCESS, ADMINS, API_USER, MANAGERS, OPERATOR, OTHER, granted, instance } from './rights-fixture';

const facts = (over: Partial<SetupFacts> = {}): SetupFacts => ({
    operator: { operator: true } as SetupFacts['operator'],
    categories: { settings: true, access: true, guests: true },
    access: ACCESS,
    existingGroupIds: [ADMINS, MANAGERS],
    apiUserExists: true,
    settings: 'ok',
    ...over,
});

async function services(ct: CtApi) {
    const store = new RadiusStore(new MemoryKv({ settings: [], access: [], guests: [] }));
    await writeAccess(store, { groups: ACCESS.groups, apiUser: ACCESS.apiUser });
    const save = vi.spyOn(store, 'saveAccess');
    return { store, save, global: { plugins: [createAppI18n('de')], provide: { [SERVICES_KEY as symbol]: { ct, store, language: 'de' } as unknown as Services } } };
}
const checked = (inputs: { element: Element }[]) => inputs.filter((i) => (i.element as HTMLInputElement).checked).map((i) => (i.element as HTMLInputElement).value);

describe('GroupPage on a re-run', () => {
    async function mountGroups(role: 'admins' | 'guestManagers', ct: CtApi, session: SetupSession = newSession()) {
        const { global, save } = await services(ct);
        const context = { moduleId: 7, me: { id: OPERATOR } } as unknown as SetupContext;
        const wrapper = mount(GroupPage, { props: { role, facts: facts({ existingGroupIds: [ADMINS, MANAGERS, OTHER] }), context, session, recheck: async () => true }, global });
        return { wrapper, save };
    }

    it('blocks "Weiter" until the stored group is shown, then lists it once, chosen', async () => {
        const ct = instance({ viewAllGroups: true });
        await granted(ct); // the stored group also holds the marker right, so it is a suggestion too
        let release = () => {};
        const group = ct.group.bind(ct);
        vi.spyOn(ct, 'group').mockImplementation(async (id) => {
            await new Promise<void>((resolve) => (release = resolve));
            return group(id);
        });
        const { wrapper, save } = await mountGroups('admins', ct);
        await flushPromises();
        const submit = wrapper.find('[data-test=group-submit]');
        expect(submit.attributes('disabled')).toBeDefined();
        await submit.trigger('click');
        expect(wrapper.emitted('done')).toBeUndefined();

        vi.mocked(ct.group).mockImplementation(group);
        release();
        await flushPromises();
        expect(submit.attributes('disabled')).toBeUndefined();
        expect(wrapper.findAll(`[data-test=suggestion-${ADMINS}]`)).toHaveLength(1);
        expect(checked(wrapper.findAll('input[type=radio]'))).toEqual([`s:${ADMINS}`]);
        await submit.trigger('click');
        await flushPromises();
        expect(wrapper.emitted('done')).toHaveLength(1);
        expect(save).not.toHaveBeenCalled();
    });

    it('a stored group whose name can’t be read is offered by its ID', async () => {
        const ct = instance();
        vi.spyOn(ct, 'group').mockRejectedValue(new Error('offline'));
        const { wrapper } = await mountGroups('admins', ct);
        await flushPromises();
        expect(wrapper.find(`[data-test=suggestion-${ADMINS}]`).text()).toContain(`ID ${ADMINS}`);
        expect(checked(wrapper.findAll('input[type=radio]'))).toEqual([`s:${ADMINS}`]);
    });

    it.each([
        ['ok', 'mit „Gruppe ändern“'],
        ['invalid', 'Prüfe das danach in ChurchTools.'],
    ] as const)('replacing a group with settings %s: points to a place that can be reached', async (settings, hint) => {
        const { wrapper } = await mountGroups('admins', instance({ viewAllGroups: true }));
        await wrapper.setProps({ facts: facts({ settings }) });
        await flushPromises();
        await wrapper.find('[data-test=kind-new] input').setValue(true);
        expect(wrapper.find('[data-test=previous-keeps]').text()).toContain('WLAN Admins');
        expect(wrapper.find('[data-test=previous-keeps]').text()).toContain(hint);
    });

    it('step 4 never offers the group just picked as the admin group, not even the stored managers group', async () => {
        const ct = instance({ viewAllGroups: true });
        await granted(ct);
        const { wrapper } = await mountGroups('guestManagers', ct, { ...newSession(), admins: { groupId: MANAGERS } });
        await flushPromises();
        expect(wrapper.find(`[data-test=suggestion-${MANAGERS}]`).exists()).toBe(false);
        expect(checked(wrapper.findAll('input[type=radio]'))).not.toContain(`s:${MANAGERS}`);
    });
});

describe('ApiUserPage on a re-run', () => {
    async function mountPage(ct: CtApi, f: SetupFacts = facts()) {
        const { global, save } = await services(ct);
        const wrapper = mount(ApiUserPage, { props: { facts: f, recheck: async () => true }, global });
        const name = () => (wrapper.find('input[role=combobox]').element as HTMLInputElement).value;
        const disabled = () => wrapper.find('[data-test=api-user-submit]').attributes('disabled') !== undefined;
        return { wrapper, save, name, disabled };
    }

    it('starts with the stored person; confirming it writes nothing', async () => {
        const { wrapper, save, name } = await mountPage(instance());
        await flushPromises();
        expect(name()).toBe('P9 X');
        await wrapper.find('[data-test=api-user-submit]').trigger('click');
        await flushPromises();
        expect(wrapper.emitted('done')).toHaveLength(1);
        expect(save).not.toHaveBeenCalled();
    });

    it('a name that arrives late does not replace the person picked meanwhile', async () => {
        const ct = instance();
        let release = () => {};
        const login = ct.personLogin.bind(ct);
        vi.spyOn(ct, 'personLogin').mockImplementation(async (id) => {
            await new Promise<void>((resolve) => (release = resolve));
            return login(id);
        });
        const { wrapper, save, name } = await mountPage(ct);
        await flushPromises();
        wrapper.findComponent({ name: 'PersonPicker' }).vm.$emit('update:selected', { id: 4, name: 'P4 X' });
        release();
        await flushPromises();
        expect(name()).toBe('P4 X');
        expect(wrapper.find('[data-test=previous-keeps]').text()).toContain('P9 X');
        await wrapper.find('[data-test=api-user-submit]').trigger('click');
        await flushPromises();
        expect(save.mock.calls.map(([value]) => value.apiUser)).toEqual([{ personId: 4 }]);
    });

    it('a stored person ChurchTools no longer has: empty, and nothing can be submitted', async () => {
        const { name, disabled } = await mountPage(instance(), facts({ apiUserExists: false }));
        await flushPromises();
        expect(name()).toBe('');
        expect(disabled()).toBe(true);
    });

    it('a name that can’t be read shows the ID', async () => {
        const ct = instance();
        vi.spyOn(ct, 'personLogin').mockRejectedValue(new Error('offline'));
        const { name, disabled } = await mountPage(ct);
        await flushPromises();
        expect(name()).toBe(`ID ${API_USER}`);
        expect(disabled()).toBe(false);
    });
});
