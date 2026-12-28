import { flushPromises, mount } from '@vue/test-utils';
import { answerConfirm, pendingConfirm } from 'ct-extension-utils';
import { MemoryKv, type CtApi } from 'ct-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SERVICES_KEY, type Services } from '@/app/services';
import { createAppI18n } from '@/i18n';
import de from '@/i18n/de';
import type { SetupContext } from '@/setup/facts';
import ApiUserPage from '@/setup/pages/ApiUserPage.vue';
import GroupPage from '@/setup/pages/GroupPage.vue';
import type { SetupFacts } from '@/setup/plan';
import { writeAccess } from '@/setup/provision/groups';
import { newSession, type LeftoverGroup, type SetupSession } from '@/setup/session';
import { ConflictError, RadiusStore } from '@/store/repository';
import { ACCESS, ADMINS, API_USER, MANAGERS, OPERATOR, OTHER, auth, granted, instance } from './rights-fixture';

beforeEach(() => {
    pendingConfirm.value = null;
});
/** Without the bidi isolates around ChurchTools names in sentences. */
const plain = (text: string | undefined) => (text ?? '').replace(/[\u2068\u2069]/g, '');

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
        ['ok', [ADMINS, MANAGERS], 'info', 'verliert sie'],
        // An unreadable value doesn't let the old group keep its rights.
        ['invalid', [ADMINS, MANAGERS], 'info', 'verliert sie'],
        // Nothing to move with: the first setup, or the other role's group is gone.
        ['missing', [ADMINS, MANAGERS], 'warning', 'entzieht sie ihr nicht'],
        ['ok', [ADMINS], 'warning', 'entzieht sie ihr nicht'],
    ] as const)('replacing a group with settings %s and groups %j says what happens to the old one', async (settings, existing, kind, hint) => {
        const { wrapper } = await mountGroups('admins', instance({ viewAllGroups: true }));
        await wrapper.setProps({ facts: facts({ settings, existingGroupIds: [...existing] }) });
        await flushPromises();
        await wrapper.find('[data-test=kind-new] input').setValue(true);
        const banner = wrapper.find('[data-test=previous-group]');
        expect(banner.classes()).toContain(`ceu-banner--${kind}`);
        expect(banner.text()).toContain('WLAN Admins');
        expect(banner.text()).toContain(hint);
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

describe('GroupPage moves the rights on a finished installation', () => {
    const UNREADABLE = de.access.grant.unreadable;
    const TABLE_ROLES = { admins: { old: ADMINS, role: 100 }, guestManagers: { old: MANAGERS, role: 110 } } as const;

    async function open(role: 'admins' | 'guestManagers', over: { facts?: Partial<SetupFacts>; session?: Partial<SetupSession>; recheck?: () => Promise<boolean> } = {}) {
        const ct = instance({ viewAllGroups: true });
        await granted(ct);
        const { global, store } = await services(ct);
        const session = { ...newSession(), ...over.session };
        const left: LeftoverGroup[] = []; // `emitted()` is empty after an unmount
        const context = { moduleId: 7, me: { id: OPERATOR } } as unknown as SetupContext;
        const wrapper = mount(GroupPage, {
            props: { role, facts: facts({ existingGroupIds: [ADMINS, MANAGERS, OTHER], ...over.facts }), context, session, recheck: over.recheck ?? (async () => true), onCreated: (o) => session.created.push(o), onLeftover: (g) => left.push(g) },
            global,
        });
        await flushPromises();
        const groups = async () => {
            const read = await store.readAccess();
            if (read.state !== 'ok') throw new Error(read.state);
            return read.value.groups;
        };
        const pick = async (id: number) => {
            await wrapper.find('[data-test=kind-other] input').setValue(true);
            await wrapper.find('[data-test=group-id]').setValue(String(id));
            await wrapper.find('[data-test=lookup]').trigger('click');
            await flushPromises();
        };
        const submit = async () => {
            await wrapper.find('[data-test=group-submit]').trigger('click');
            await flushPromises();
        };
        const answer = async (confirmed: boolean) => {
            answerConfirm({ confirmed });
            await flushPromises();
        };
        return { ct, store, wrapper, session, left, groups, pick, submit, answer };
    }

    it.each(['admins', 'guestManagers'] as const)('%s: asks naming both groups, then grants, saves and revokes', async (role) => {
        const { ct, wrapper, groups, pick, submit, answer } = await open(role);
        const { old, role: oldRole } = TABLE_ROLES[role];
        expect(await ct.domainPermissions('group_role', oldRole)).not.toEqual([]);
        const add = vi.spyOn(ct, 'addMember');
        await pick(OTHER);
        await submit();
        expect(pendingConfirm.value?.subject).toMatchObject({ name: 'Technik', detail: `ID ${OTHER}` });
        const text = plain(pendingConfirm.value?.text);
        expect(text).toContain(role === 'admins' ? 'die alte Gruppe „WLAN Admins“ (ID 10)' : 'die alte Gruppe „WLAN-Verwalter“ (ID 11)');
        expect(text).toContain(role === 'admins' ? 'WLAN-Verwalter-Gruppe „WLAN-Verwalter“ (ID 11)' : 'Admin-Gruppe „WLAN Admins“ (ID 10)');
        expect((await groups())[role].groupId).toBe(old);
        await answer(true);
        expect((await groups())[role].groupId).toBe(OTHER);
        expect(await ct.domainPermissions('group_role', oldRole)).toEqual([]);
        expect(wrapper.emitted('done')).toHaveLength(1);
        expect(add).not.toHaveBeenCalled(); // an existing group is used as it is
    });

    it.each(['admins', 'guestManagers'] as const)('%s: a cancelled question changes nothing and stays on the page', async (role) => {
        const { ct, wrapper, groups, pick, submit, answer } = await open(role);
        const apply = vi.spyOn(ct, 'applyPermissions');
        const create = vi.spyOn(ct, 'createGroup');
        await wrapper.find('[data-test=kind-new] input').setValue(true);
        await submit();
        await answer(false);
        await pick(OTHER);
        await submit();
        await answer(false);
        expect(apply).not.toHaveBeenCalled();
        expect(create).not.toHaveBeenCalled();
        expect(await groups()).toEqual(ACCESS.groups);
        expect(wrapper.emitted('done')).toBeUndefined();
        expect(wrapper.find('[data-test=group-submit]').attributes('disabled')).toBeUndefined();
    });

    it('refuses the other role’s group before asking', async () => {
        const { wrapper, pick, submit } = await open('admins');
        await pick(MANAGERS);
        await submit();
        expect(pendingConfirm.value).toBeNull();
        expect(wrapper.text()).toContain('Das ist die Gruppe der WLAN-Verwalter');
        expect(wrapper.emitted('done')).toBeUndefined();
    });

    it('a new admin group: the operator is its member, it is listed as created', async () => {
        const { ct, wrapper, session, groups, submit, answer } = await open('admins');
        const add = vi.spyOn(ct, 'addMember');
        await wrapper.find('[data-test=kind-new] input').setValue(true);
        await submit();
        await answer(true);
        const id = (await groups()).admins.groupId;
        expect(id).not.toBe(ADMINS);
        expect(add.mock.calls.map(([group, person]) => [group, person])).toEqual([[id, OPERATOR]]);
        expect(session.created).toEqual([{ type: 'group', name: 'WLAN-Admins', id }]);
        expect(await ct.domainPermissions('group_role', 100)).toEqual([]);
    });

    it('a failed grant keeps the old group; the next try uses the group already created', async () => {
        const { ct, wrapper, session, groups, submit, answer } = await open('admins');
        const create = vi.spyOn(ct, 'createGroup');
        const apply = vi.spyOn(ct, 'applyPermissions').mockRejectedValueOnce(new Error('network'));
        await wrapper.find('[data-test=kind-new] input').setValue(true);
        await submit();
        await answer(true);
        expect((await groups()).admins.groupId).toBe(ADMINS);
        expect(wrapper.text()).toContain('eingetragen ist aber noch die alte');
        expect(wrapper.emitted('done')).toBeUndefined();
        expect(apply).toHaveBeenCalledTimes(1);
        expect(wrapper.emitted('leftover')).toEqual([[{ id: session.created[0]!.id, name: 'WLAN-Admins' }]]);

        await submit();
        await answer(true);
        expect(create).toHaveBeenCalledTimes(1);
        expect(session.created).toHaveLength(1);
        expect((await groups()).admins.groupId).toBe(session.created[0]!.id);
        expect(wrapper.emitted('done')).toHaveLength(1);
    });

    it.each([
        ['admins', 100, 'Die Admins nutzen jetzt die neue Gruppe. Der alten Gruppe „WLAN Admins“ konnten'],
        ['guestManagers', 110, 'nutzen jetzt die neue Gruppe. Der alten Gruppe „WLAN-Verwalter“ konnten'],
    ] as const)('%s: a failed revoke says what is left; "Fortsetzen" finishes it without asking again', async (role, oldRole, message) => {
        const { ct, left, wrapper, groups, pick, submit, answer } = await open(role);
        const apply = ct.applyPermissions.bind(ct);
        let fail = true;
        vi.spyOn(ct, 'applyPermissions').mockImplementation(async (c) => {
            if (fail && c.some((x) => x.operation === 'delete')) throw new Error('network');
            return apply(c);
        });
        await pick(OTHER);
        await submit();
        await answer(true);
        expect((await groups())[role].groupId).toBe(OTHER);
        expect(plain(wrapper.text())).toContain(message);
        expect(wrapper.emitted('done')).toBeUndefined();
        expect(wrapper.find('[data-test=kind-new]').exists()).toBe(false);
        expect(wrapper.find('[data-test=previous-group]').exists()).toBe(false);
        expect(wrapper.find('[data-test=group-submit]').text()).toBe('Fortsetzen');
        await submit(); // fails again
        expect(wrapper.find('[data-test=group-submit]').text()).toBe('Fortsetzen');
        fail = false;
        await submit();
        expect(pendingConfirm.value).toBeNull();
        expect(await ct.domainPermissions('group_role', oldRole)).toEqual([]);
        expect(wrapper.emitted('done')).toHaveLength(1);
        wrapper.unmount();
        expect(left).toEqual([]); // nothing is left once it is through
    });

    it.each(['admins', 'guestManagers'] as const)('%s: a failed save keeps the old group and its rights, names the new one as left over, and can be tried again', async (role) => {
        const { ct, store, wrapper, groups, pick, submit, answer } = await open(role);
        const { old, role: oldRole } = TABLE_ROLES[role];
        vi.spyOn(store, 'saveAccess').mockRejectedValueOnce(new Error('network'));
        await pick(OTHER);
        await submit();
        await answer(true);
        expect((await groups())[role].groupId).toBe(old);
        expect(await ct.domainPermissions('group_role', oldRole)).not.toEqual([]);
        expect(wrapper.text()).toContain('eingetragen ist aber noch die alte');
        expect(wrapper.find('[data-test=group-submit]').text()).toBe('Weiter');
        expect(wrapper.emitted('leftover')).toEqual([[{ id: OTHER, name: 'Technik' }]]);
        await submit();
        await answer(true);
        expect((await groups())[role].groupId).toBe(OTHER);
        expect(wrapper.emitted('done')).toHaveLength(1);
    });

    it.each([
        ['admins', 'WLAN Admins'],
        ['guestManagers', 'WLAN-Verwalter'],
    ] as const)('%s: continuing fails before the revoke: still says that the new group is stored; leaving then names both', async (role, oldName) => {
        const { ct, left, wrapper, pick, submit, answer } = await open(role);
        const apply = ct.applyPermissions.bind(ct);
        let failAll = false;
        vi.spyOn(ct, 'applyPermissions').mockImplementation(async (c) => {
            if (failAll || c.some((x) => x.operation === 'delete')) throw new Error('network');
            return apply(c);
        });
        await pick(OTHER);
        await submit();
        await answer(true);
        failAll = true;
        await submit();
        expect(plain(wrapper.text())).toContain(`nutzen jetzt die neue Gruppe. Der alten Gruppe „${oldName}“ konnten`);
        expect(wrapper.text()).not.toContain('eingetragen ist aber noch die alte');
        expect(left).toEqual([]);
        wrapper.unmount();
        expect(left).toEqual([{ id: TABLE_ROLES[role].old, name: oldName }, { id: OTHER, name: 'Technik' }]);
    });

    it('a conflict while saving names the new group, which may hold rights already', async () => {
        const { ct, store, wrapper, groups, pick, submit, answer } = await open('admins');
        vi.spyOn(store, 'saveAccess').mockRejectedValueOnce(new ConflictError('changed'));
        await pick(OTHER);
        await submit();
        await answer(true);
        expect((await groups()).admins.groupId).toBe(ADMINS);
        expect(await ct.domainPermissions('group_role', 120)).not.toEqual([]);
        expect(plain(wrapper.text())).toContain('Jemand hat den Zugriff inzwischen geändert');
        expect(plain(wrapper.text())).toContain('Die neue Gruppe „Technik“ hat vielleicht schon Rechte');
    });

    it.each(['ok', 'missing'] as const)('settings %s: an admin group whose first member couldn’t be added gets them on the next try', async (settings) => {
        const { ct, session, wrapper, groups, submit, answer } = await open('admins', { facts: { settings } });
        const asks = settings === 'ok';
        const create = vi.spyOn(ct, 'createGroup');
        const add = vi.spyOn(ct, 'addMember').mockRejectedValueOnce(new Error('network'));
        await wrapper.find('[data-test=kind-new] input').setValue(true);
        await submit();
        if (asks) await answer(true);
        expect(session.created).toHaveLength(1);
        expect(wrapper.emitted('leftover')).toBeUndefined(); // nothing was granted yet
        const id = session.created[0]!.id;
        expect((await groups()).admins.groupId).toBe(ADMINS);
        await submit();
        if (asks) await answer(true);
        expect(create).toHaveBeenCalledTimes(1);
        expect(add.mock.lastCall?.slice(0, 2)).toEqual([id, OPERATOR]);
        expect((await ct.group(id)).memberCount).toBe(1);
        expect((await groups()).admins.groupId).toBe(id);
    });

    it('a failed revoke with a new managers group: listed as created once, nobody added, not created again', async () => {
        const { ct, session, wrapper, submit, answer } = await open('guestManagers');
        const apply = ct.applyPermissions.bind(ct);
        let fail = true;
        vi.spyOn(ct, 'applyPermissions').mockImplementation(async (c) => {
            if (fail && c.some((x) => x.operation === 'delete')) throw new Error('network');
            return apply(c);
        });
        const create = vi.spyOn(ct, 'createGroup');
        const add = vi.spyOn(ct, 'addMember');
        await wrapper.find('[data-test=kind-new] input').setValue(true);
        await submit();
        await answer(true);
        expect(session.created).toHaveLength(1);
        fail = false;
        await submit();
        expect(create).toHaveBeenCalledTimes(1);
        expect(add).not.toHaveBeenCalled();
        expect(session.created).toHaveLength(1);
        expect(wrapper.emitted('done')).toHaveLength(1);
    });

    it('"Fortsetzen" after somebody changed the groups: stops, and names both groups that may hold rights', async () => {
        const { ct, store, wrapper, pick, submit, answer } = await open('admins');
        const apply = ct.applyPermissions.bind(ct);
        vi.spyOn(ct, 'applyPermissions').mockImplementation(async (c) => {
            if (c.some((x) => x.operation === 'delete')) throw new Error('network');
            return apply(c);
        });
        await pick(OTHER);
        await submit();
        await answer(true);
        await writeAccess(store, { groups: { admins: { groupId: 77 }, guestManagers: { groupId: MANAGERS } } });
        await submit();
        expect(plain(wrapper.text())).toContain('Jemand hat den Zugriff inzwischen geändert');
        expect(plain(wrapper.text())).toContain('Die bisherige Gruppe „WLAN Admins“ und die neue Gruppe „Technik“ haben vielleicht noch Rechte');
        expect(wrapper.text()).not.toContain('nutzen jetzt die neue Gruppe');
        expect(wrapper.emitted('done')).toBeUndefined();
    });

    it.each([
        ['admins', { settings: 'missing' }],
        ['guestManagers', { settings: 'missing' }],
        ['admins', { existingGroupIds: [ADMINS] }],
    ] as const)('nothing to move with (%s, %j): stores the choice without a question, grants and revokes nothing', async (role, over) => {
        const { ct, wrapper, groups, pick, submit } = await open(role, { facts: over as unknown as Partial<SetupFacts> });
        const apply = vi.spyOn(ct, 'applyPermissions');
        await pick(OTHER);
        await submit();
        expect(pendingConfirm.value).toBeNull();
        expect(apply).not.toHaveBeenCalled();
        expect(wrapper.emitted('done')).toHaveLength(1);
        if ('settings' in over) expect((await groups())[role].groupId).toBe(OTHER);
        else expect(wrapper.emitted('admins')).toEqual([[OTHER]]);
    });

    it('without the operator’s rights nothing is asked or changed, not even when continuing', async () => {
        let operator = false;
        const { ct, wrapper, groups, pick, submit, answer } = await open('admins', { recheck: async () => operator });
        const apply = ct.applyPermissions.bind(ct);
        const sent = vi.spyOn(ct, 'applyPermissions').mockImplementation(async (c) => {
            if (c.some((x) => x.operation === 'delete')) throw new Error('network');
            return apply(c);
        });
        await pick(OTHER);
        await submit();
        expect(pendingConfirm.value).toBeNull();
        expect((await groups()).admins.groupId).toBe(ADMINS);
        operator = true;
        await submit();
        await answer(true);
        operator = false;
        sent.mockClear();
        await submit();
        expect(sent).not.toHaveBeenCalled();
        expect(wrapper.emitted('done')).toBeUndefined();
    });

    it('leaving the page while the question is open changes nothing', async () => {
        const { ct, wrapper, groups, pick, submit, answer } = await open('admins');
        const apply = vi.spyOn(ct, 'applyPermissions');
        await pick(OTHER);
        await submit();
        wrapper.unmount();
        await answer(true);
        expect(apply).not.toHaveBeenCalled();
        expect((await groups()).admins.groupId).toBe(ADMINS);
    });

    it.each([
        ['admins', 'ok', false],
        ['guestManagers', 'ok', false],
        ['admins', 'missing', true],
        ['guestManagers', 'missing', true],
    ] as const)('%s changed meanwhile, settings %s, another group picked %s: nothing is written over it', async (changed, settings, other) => {
        const { store, wrapper, groups, pick, submit } = await open('guestManagers', { facts: { settings } });
        const now = { ...ACCESS.groups, [changed]: { groupId: 77 } };
        await writeAccess(store, { groups: now });
        if (other) await pick(OTHER);
        await submit();
        expect(wrapper.text()).toContain('Jemand hat den Zugriff inzwischen geändert');
        expect(await groups()).toEqual(now);
        expect(wrapper.emitted('done')).toBeUndefined();
    });

    it('step 4 after a new admin group in step 3 while the managers group is gone: stores both', async () => {
        const { wrapper, groups, submit } = await open('guestManagers', { facts: { existingGroupIds: [ADMINS, OTHER] }, session: { admins: { groupId: OTHER } } });
        await wrapper.find('[data-test=kind-new] input').setValue(true);
        await submit();
        const now = await groups();
        expect(now.admins.groupId).toBe(OTHER);
        expect([ADMINS, MANAGERS, OTHER]).not.toContain(now.guestManagers.groupId);
        expect(wrapper.emitted('done')).toHaveLength(1);
    });

    it('a new managers group gets no member, not even on the next try', async () => {
        const { ct, wrapper, submit, answer } = await open('guestManagers');
        const add = vi.spyOn(ct, 'addMember');
        vi.spyOn(ct, 'applyPermissions').mockRejectedValueOnce(new Error('network'));
        await wrapper.find('[data-test=kind-new] input').setValue(true);
        await submit();
        await answer(true);
        await submit();
        await answer(true);
        expect(wrapper.emitted('done')).toHaveLength(1);
        expect(add).not.toHaveBeenCalled();
    });

    it('continuing clears the error and still names what the old group holds for all categories', async () => {
        const { ct, wrapper, pick, submit, answer } = await open('admins');
        await ct.applyPermissions([{ domainType: 'group_role', domainId: 100, operation: 'save', authId: auth('ctradius:view custom data'), dataId: [-1] }]);
        const apply = ct.applyPermissions.bind(ct);
        let fail = true;
        vi.spyOn(ct, 'applyPermissions').mockImplementation(async (c) => {
            if (fail && c.some((x) => x.operation === 'delete')) throw new Error('network');
            return apply(c);
        });
        await pick(OTHER);
        await submit();
        await answer(true);
        fail = false;
        await submit();
        expect(wrapper.find('[data-test=kept-rights]').exists()).toBe(true);
        expect(wrapper.find('.ceu-banner--error').exists()).toBe(false);
        expect(wrapper.find('[data-test=group-submit]').text()).toBe('Weiter');
    });

    it('never asks with a group name that isn’t the one that would lose its rights', async () => {
        const { ct, wrapper, pick, submit } = await open('admins');
        const apply = vi.spyOn(ct, 'applyPermissions');
        await wrapper.setProps({ facts: facts({ existingGroupIds: [77, MANAGERS, OTHER], access: { ...ACCESS, groups: { ...ACCESS.groups, admins: { groupId: 77 } } } }) });
        await pick(OTHER);
        await submit();
        expect(pendingConfirm.value).toBeNull();
        expect(apply).not.toHaveBeenCalled();
        expect(wrapper.text()).toContain('Jemand hat den Zugriff inzwischen geändert');
    });

    it.each([false, true])('step 4 stops when the stored admin group is not the one confirmed in step 3 (another group picked: %s)', async (other) => {
        const { ct, wrapper, groups, submit } = await open('guestManagers', { session: { admins: { groupId: OTHER } } });
        const apply = vi.spyOn(ct, 'applyPermissions');
        if (other) await wrapper.find('[data-test=kind-new] input').setValue(true);
        await submit();
        expect(pendingConfirm.value).toBeNull();
        expect(apply).not.toHaveBeenCalled();
        expect(wrapper.text()).toContain('Jemand hat den Zugriff inzwischen geändert');
        expect((await groups()).admins.groupId).toBe(ADMINS);
        expect(wrapper.emitted('done')).toBeUndefined();
    });

    it('a chosen group without a name is refused', async () => {
        const { ct, wrapper, pick, submit } = await open('admins');
        const details = ct.groupDetails.bind(ct);
        vi.spyOn(ct, 'groupDetails').mockImplementation(async (id) => ({ ...(await details(id)), ...(id === OTHER ? { name: ' ' } : {}) }));
        await pick(OTHER);
        await submit();
        expect(pendingConfirm.value).toBeNull();
        expect(wrapper.find('.ceu-banner--error').text()).toContain(UNREADABLE);
    });

    it('rights the old group holds for all categories are named before the next step', async () => {
        const { ct, wrapper, pick, submit, answer } = await open('admins');
        await ct.applyPermissions([{ domainType: 'group_role', domainId: 100, operation: 'save', authId: auth('ctradius:view custom data'), dataId: [-1] }]);
        await pick(OTHER);
        await submit();
        await answer(true);
        const text = wrapper.find('[data-test=kept-rights]').text();
        expect(text).toContain('WLAN Admins');
        expect(text).toContain('ctradius:view custom data');
        expect(wrapper.emitted('done')).toBeUndefined();
        await submit();
        expect(wrapper.emitted('done')).toHaveLength(1);
    });

    it('asks nothing when the other role’s group can’t be named', async () => {
        const { ct, wrapper, pick, submit } = await open('admins');
        const group = ct.group.bind(ct);
        vi.spyOn(ct, 'group').mockImplementation(async (id) => {
            if (id === MANAGERS) throw new Error('offline');
            return group(id);
        });
        await pick(OTHER);
        await submit();
        expect(pendingConfirm.value).toBeNull();
        expect(wrapper.find('.ceu-banner--error').text()).toContain(UNREADABLE);
        expect(wrapper.emitted('done')).toBeUndefined();
    });

    it.each(['admins', 'guestManagers'] as const)('groups changed since the page loaded (%s): nothing is granted or revoked', async (changed) => {
        const { ct, store, wrapper, groups, pick, submit, answer } = await open('admins');
        await pick(OTHER);
        await submit();
        await writeAccess(store, { groups: { ...ACCESS.groups, [changed]: { groupId: 77 } } });
        const apply = vi.spyOn(ct, 'applyPermissions');
        await answer(true);
        expect(apply).not.toHaveBeenCalled();
        expect((await groups())[changed].groupId).toBe(77);
        expect(wrapper.text()).toContain('Jemand hat den Zugriff inzwischen geändert');
        expect(wrapper.text()).not.toContain('hat vielleicht schon Rechte');
        expect(wrapper.emitted('leftover')).toBeUndefined(); // it stopped before any grant
        expect(wrapper.emitted('done')).toBeUndefined();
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
