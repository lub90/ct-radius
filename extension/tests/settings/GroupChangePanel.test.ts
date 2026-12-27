/** The panel when the page around it reads `access` again: it keeps to what its question named. */
import { flushPromises, mount } from '@vue/test-utils';
import { MemoryKv } from 'ct-utils';
import { answerConfirm, pendingConfirm } from 'ct-extension-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SERVICES_KEY, type Services } from '@/app/services';
import { createAppI18n } from '@/i18n';
import type { Access } from '@/model/schemas';
import GroupChangePanel from '@/settings/GroupChangePanel.vue';
import { RadiusStore } from '@/store/repository';
import { ACCESS, IDS, OTHER, auth, granted, instance } from '../setup/rights-fixture';

const EDIT = auth('ctradius:edit custom data');
const plain = (text: string) => text.replace(/[\u2068\u2069]/g, '');

async function ask() {
    const ct = instance({ viewAllGroups: true });
    await granted(ct);
    // Held for all categories, so the change has something to report about the old group.
    await ct.applyPermissions([{ domainType: 'group_role', domainId: 100, operation: 'save', authId: EDIT, dataId: [-1] }]);
    const store = new RadiusStore(new MemoryKv({ settings: [], access: [], guests: [] }));
    const access = await store.saveAccess({ groups: ACCESS.groups, apiUser: ACCESS.apiUser }, null);
    const wrapper = mount(GroupChangePanel, {
        props: { role: 'admins', access, oldName: 'WLAN Admins', otherName: 'WLAN-Verwalter', categories: IDS.categories },
        global: { plugins: [createAppI18n('de')], provide: { [SERVICES_KEY as symbol]: { ct, store, language: 'de' } as unknown as Services } },
    });
    await wrapper.find('input[type=radio][value=existing]').setValue(true);
    await wrapper.find('[data-test=group-id]').setValue(String(OTHER));
    await wrapper.find('[data-test=lookup]').trigger('click');
    await flushPromises();
    await wrapper.find('[data-test=change-submit]').trigger('click');
    return { ct, store, access, wrapper };
}
const stored = async (store: RadiusStore): Promise<Access> => {
    const r = await store.readAccess();
    if (r.state !== 'ok') throw new Error(r.state);
    return r.value;
};

beforeEach(() => {
    pendingConfirm.value = null;
});

describe('GroupChangePanel', () => {
    it('access changed and read again while the question is open: nothing is written', async () => {
        const { ct, store, access, wrapper } = await ask();
        const changed = await store.saveAccess({ groups: { ...access.groups, admins: { groupId: 13 } } }, access.revision);
        await wrapper.setProps({ access: changed, oldName: 'Andere' });
        const apply = vi.spyOn(ct, 'applyPermissions');
        answerConfirm({ confirmed: true });
        await flushPromises();
        expect(apply).not.toHaveBeenCalled();
        expect((await stored(store)).groups.admins.groupId).toBe(13);
        expect(wrapper.text()).toContain('Jemand hat den Zugriff inzwischen geändert.');
    });

    it('"Fortsetzen" after the page has read the new group: takes the rights from the old one and names it', async () => {
        const { ct, store, wrapper } = await ask();
        const apply = ct.applyPermissions.bind(ct);
        const spy = vi.spyOn(ct, 'applyPermissions').mockImplementation(async (c) => (c.some((x) => x.operation === 'delete') ? Promise.reject(new Error('network')) : apply(c)));
        answerConfirm({ confirmed: true });
        await flushPromises();
        await wrapper.setProps({ access: await stored(store), oldName: 'Technik' });
        await wrapper.findAll('button').find((b) => b.text() === 'Fortsetzen')!.trigger('click');
        await flushPromises();
        expect(plain(wrapper.text())).toContain('„WLAN Admins“');
        expect(plain(wrapper.text())).not.toContain('„Technik“');
        spy.mockImplementation(apply);
        await wrapper.findAll('button').find((b) => b.text() === 'Fortsetzen')!.trigger('click');
        await flushPromises();
        expect(await ct.domainPermissions('group_role', 100)).toEqual([{ authId: EDIT, dataId: [-1] }]);
        expect(plain(String(wrapper.emitted('done')?.[0]?.[0]))).toContain('Die alte Gruppe „WLAN Admins“ hat für alle Kategorien weiterhin: ctradius:edit custom data.');
    });
});
