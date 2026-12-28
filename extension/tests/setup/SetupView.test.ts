import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { ChurchToolsKv, type CtValue, type PermissionChange, type Permissions } from 'ct-utils';
import { answerConfirm, pendingConfirm } from 'ct-extension-utils';
import { createFakeChurchTools, type FakeCtSeed } from 'ct-utils/fake';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';
import { createMemoryHistory } from 'vue-router';
import { SERVICES_KEY, type Services } from '@/app/services';
import { APP_STATE_KEY, type AppStateHandle } from '@/app/useAppState';
import { createAppI18n } from '@/i18n';
import { createAppRouter } from '@/router';
import SetupView from '@/setup/SetupView.vue';
import { RadiusStore } from '@/store/repository';

const MODULE = 7;
const OPERATOR = 1;
const TECHNIK = 12;
const API_USER = 9;
const OPERATOR_RIGHTS: Permissions = {
    view: true, 'create custom category': true, 'view custom category': [], 'edit custom category': [], 'delete custom category': [],
    'view custom data': [], 'create custom data': [], 'edit custom data': [], 'delete custom data': [],
};

/** Today's settings value, as the old extension stored it (fields of f055c96), byte for byte. */
const LEGACY_SETTINGS =
    '{"allowedVlans":[{"id":30,"name":"Gäste"},{"id":40,"name":"Technik"}],"defaultVlan":30,"vlanRequired":true,"passwordLength":10,"usernameLength":5,"usernamePrefix":"gast-","guestSSID":"Gemeinde-Gast","specialChars":"!?"}';
/** Three guests in the old ISO format (a permanent guest didn't exist before the rework). */
const GUESTS = [
    '{"username":"gast-a1b2c","password":"Xy7!pQ2mZr","valid":{"from":"2026-11-01T09:00:00.000Z","to":"2026-11-30T22:00:00.000Z"},"assignedVlan":30,"comment":"Jugendfreizeit"}',
    '{"username":"gast-k7m2p","password":"aB3?cD4eF5","valid":{"from":"2025-01-01T00:00:00.000Z","to":"2025-01-02T00:00:00.000Z"}}',
    '{"username": "gast-q3x9a", "password": "pW9!zz", "valid": {"from": "2026-12-20T08:00:00.000Z", "to": "2027-01-05T16:00:00.000Z"}, "assignedVlan": 40}',
];

function legacyInstance() {
    const values: CtValue[] = [{ id: 1, dataCategoryId: 1, value: LEGACY_SETTINGS }, ...GUESTS.map((value, i) => ({ id: 2 + i, dataCategoryId: 3, value }))];
    const seed: FakeCtSeed = {
        moduleKey: 'ctradius',
        moduleId: MODULE,
        currentPersonId: OPERATOR,
        persons: [
            { id: OPERATOR, firstName: 'Olga', lastName: 'Operator' },
            { id: 4, firstName: 'Tina', lastName: 'Technik' },
            { id: API_USER, firstName: 'Radius', lastName: 'Server' },
        ],
        groups: [{ id: TECHNIK, name: 'Technik', memberIds: [4] }],
        groupRoles: [{ id: 120, groupId: TECHNIK, isDefault: true }],
        // Today: `settings` and `guests`, no `access`.
        categories: [{ id: 1, name: 'settings', shorty: 'settings' }, { id: 3, name: 'guests', shorty: 'guests' }],
        values,
        permissions: OPERATOR_RIGHTS,
        superAdminIds: [OPERATOR],
        // Rights granted by hand: „Technik“ manages guests and settings, the API user reads both.
        grants: [
            { domainType: 'group_role', domainId: 120, right: 'view' },
            { domainType: 'group_role', domainId: 120, right: 'view custom category', ids: [1, 3] },
            { domainType: 'group_role', domainId: 120, right: 'view custom data', ids: [1, 3] },
            { domainType: 'group_role', domainId: 120, right: 'edit custom data', ids: [1, 3] },
            { domainType: 'group_role', domainId: 120, right: 'create custom data', ids: [3] },
            { domainType: 'group_role', domainId: 120, right: 'delete custom data', ids: [3] },
            { domainType: 'person', domainId: API_USER, right: 'view custom category', ids: [1, 3] },
            { domainType: 'person', domainId: API_USER, right: 'view custom data', ids: [1, 3] },
        ],
    };
    return createFakeChurchTools(seed);
}

async function mountWizard(ct: ReturnType<typeof legacyInstance>) {
    const store = new RadiusStore(new ChurchToolsKv(ct, 'ctradius'));
    const router = createAppRouter(createMemoryHistory());
    await router.push('/settings/setup');
    const reload = vi.fn(async () => {});
    const handle = { operator: ref(true), reload } as unknown as AppStateHandle;
    const services = { ct, store, language: 'de' } as unknown as Services;
    const wrapper = mount(SetupView, {
        global: { plugins: [createAppI18n('de'), router], provide: { [SERVICES_KEY as symbol]: services, [APP_STATE_KEY as symbol]: handle } },
        attachTo: document.body,
    });
    await settle();
    return { wrapper, store, router, reload };
}

async function settle() {
    for (let i = 0; i < 5; i++) await flushPromises();
}
const title = (w: VueWrapper) => w.find('[data-test=step-title]').text();
/** Without the bidi isolates around ChurchTools names in sentences. */
const plain = (text: string) => text.replace(/[\u2068\u2069]/g, '');
const click = async (w: VueWrapper, selector: string) => {
    await w.find(selector).trigger('click');
    await settle();
};
/** Step 7: clicks, answers one dialog per recipient with yes and returns what they said. */
const finish = async (w: VueWrapper) => {
    await click(w, '[data-test=finish]');
    const asked = [];
    while (pendingConfirm.value) {
        const { title: heading, text, subject } = pendingConfirm.value;
        asked.push({ heading, text: plain(text), subject });
        answerConfirm({ confirmed: true });
        await settle();
    }
    return asked;
};
/** Step 5: types into the person search and picks the first hit. */
const pickPerson = async (w: VueWrapper, query: string) => {
    await w.find('input[role=combobox]').setValue(query);
    await new Promise((resolve) => setTimeout(resolve, 300));
    await settle();
    await w.find('[role=option]').trigger('click');
    await settle();
};
/** Steps 2 to 6 of a first run: Technik as admins, a new managers group, the API user. */
const toStep7 = async (w: VueWrapper) => {
    await click(w, '[data-test=categories-run]');
    await w.find(`[data-test=suggestion-${TECHNIK}] input`).setValue(true);
    await click(w, '[data-test=group-submit]');
    await w.find('[data-test=kind-new] input').setValue(true);
    await click(w, '[data-test=group-submit]');
    await w.find('input[role=combobox]').setValue('Radius');
    await new Promise((resolve) => setTimeout(resolve, 300));
    await settle();
    await w.find('[role=option]').trigger('click');
    await click(w, '[data-test=api-user-submit]');
    await click(w, '[data-test=settings-submit]');
};
beforeEach(() => {
    pendingConfirm.value = null;
});
const sentChanges = (ct: ReturnType<typeof legacyInstance>) => {
    const sent: PermissionChange[] = [];
    const apply = ct.applyPermissions.bind(ct);
    vi.spyOn(ct, 'applyPermissions').mockImplementation(async (c) => {
        sent.push(...c);
        return apply(c);
    });
    return sent;
};

describe('SetupView: migrating an existing installation', () => {
    it('adopts today\'s settings and guests: guests byte-for-byte unchanged, settings with schema 1, access with both groups', async () => {
        const ct = legacyInstance();
        const sent = sentChanges(ct);
        const { wrapper, store, reload } = await mountWizard(ct);

        // Step 2: the operator can't see the categories yet; `access` is missing.
        expect(title(wrapper)).toBe('Schritt 2 von 7: Kategorien');
        await click(wrapper, '[data-test=categories-run]');

        // Step 3: the hand-granted group is offered and chosen.
        expect(title(wrapper)).toBe('Schritt 3 von 7: Admin-Gruppe');
        const suggestion = wrapper.find(`[data-test=suggestion-${TECHNIK}]`);
        expect(suggestion.exists()).toBe(true);
        expect(suggestion.text()).toContain('Technik');
        await suggestion.find('input').setValue(true);
        await click(wrapper, '[data-test=group-submit]');

        // Step 4: a new managers group (the admins' group isn't offered again).
        expect(title(wrapper)).toBe('Schritt 4 von 7: WLAN-Verwalter-Gruppe');
        expect(wrapper.find(`[data-test=suggestion-${TECHNIK}]`).exists()).toBe(false);
        await wrapper.find('[data-test=kind-new] input').setValue(true);
        expect((wrapper.find('[data-test=group-name]').element as HTMLInputElement).value).toBe('WLAN-Verwalter');
        await click(wrapper, '[data-test=group-submit]');
        const groupsStored = await store.readAccess();
        expect(groupsStored.state).toBe('ok');

        // Step 5: the API user, picked with the person search.
        expect(title(wrapper)).toBe('Schritt 5 von 7: ct-radius-API-Nutzer');
        const search = wrapper.find('input[role=combobox]');
        await search.setValue('Radius');
        await new Promise((resolve) => setTimeout(resolve, 300));
        await settle();
        await wrapper.find('[role=option]').trigger('click');
        await click(wrapper, '[data-test=api-user-submit]');

        // Step 6: prefilled from the legacy value.
        expect(title(wrapper)).toBe('Schritt 6 von 7: Gäste & VLANs & Zettel');
        const value = (sel: string) => (wrapper.find(`[data-test=${sel}]`).element as HTMLInputElement).value;
        expect(value('prefix')).toBe('gast-');
        expect(value('usernameLength')).toBe('5');
        expect(value('passwordLength')).toBe('10');
        expect(value('specialChars')).toBe('!?');
        expect(value('ssid')).toBe('Gemeinde-Gast');
        expect(wrapper.findAll('[data-test=vlan-row]')).toHaveLength(2);
        await click(wrapper, '[data-test=settings-submit]');

        // Step 7: grant, check, settings last.
        expect(title(wrapper)).toBe('Schritt 7 von 7: Fertig');
        await finish(wrapper);
        expect(wrapper.find('[data-test=finished]').exists()).toBe(true);

        // Guests: byte-for-byte the same values, same IDs, nothing else in the category.
        const guests = ct.dumpValues().filter((v) => v.dataCategoryId === 3);
        expect(guests).toEqual(GUESTS.map((value, i) => ({ id: 2 + i, dataCategoryId: 3, value })));
        // Settings: the old value rewritten in place with schema 1 and every old field.
        const settings = ct.dumpValues().filter((v) => v.dataCategoryId === 1);
        expect(settings).toHaveLength(1);
        expect(settings[0]!.id).toBe(1);
        expect(JSON.parse(settings[0]!.value)).toEqual({ ...JSON.parse(LEGACY_SETTINGS), schema: 1, revision: 1, slip: {} });
        // Access: both groups and the API user.
        const access = await store.readAccess();
        if (access.state !== 'ok') throw new Error(access.state);
        expect(access.value.groups.admins.groupId).toBe(TECHNIK);
        expect(access.value.groups.guestManagers.groupId).not.toBe(TECHNIK);
        expect(access.value.apiUser).toEqual({ personId: API_USER });
        // The wizard never revokes.
        expect(sent.length).toBeGreaterThan(0);
        expect(sent.filter((c) => c.operation !== 'save')).toEqual([]);

        await click(wrapper, '[data-test=to-guests]');
        expect(reload).toHaveBeenCalled();
        wrapper.unmount();
    });

    it('a re-run shows every step prefilled, writes nothing for unchanged ones, and finishes with the loaded revision', async () => {
        const ct = legacyInstance();
        const first = await mountWizard(ct);
        await toStep7(first.wrapper);
        await finish(first.wrapper);
        first.wrapper.unmount();
        const before = await first.store.readAccess();

        const { wrapper, store } = await mountWizard(ct);
        expect(title(wrapper)).toBe('Schritt 3 von 7: Admin-Gruppe');
        const current = wrapper.find(`[data-test=suggestion-${TECHNIK}]`);
        expect(current.text()).toContain('Technik');
        expect(current.text()).toContain('bisher');
        expect((current.find('input').element as HTMLInputElement).checked).toBe(true);
        expect(wrapper.find('[data-test=previous-group]').exists()).toBe(false);
        await click(wrapper, '[data-test=group-submit]');
        expect(title(wrapper)).toBe('Schritt 4 von 7: WLAN-Verwalter-Gruppe');
        expect(wrapper.find('[data-test=previous-group]').exists()).toBe(false);
        expect(wrapper.findAll('input[type=radio]').find((r) => (r.element as HTMLInputElement).checked)!.element.closest('[data-test]')!.textContent).toContain('WLAN-Verwalter');
        await click(wrapper, '[data-test=group-submit]');
        expect(title(wrapper)).toBe('Schritt 5 von 7: ct-radius-API-Nutzer');
        expect((wrapper.find('input[role=combobox]').element as HTMLInputElement).value).toBe('Radius Server');
        await click(wrapper, '[data-test=api-user-submit]');
        expect(await store.readAccess()).toEqual(before);

        expect(title(wrapper)).toBe('Schritt 6 von 7: Gäste & VLANs & Zettel');
        expect((wrapper.find('[data-test=prefix]').element as HTMLInputElement).value).toBe('gast-');
        await wrapper.find('[data-test=heading]').setValue('Willkommen');
        await click(wrapper, '[data-test=settings-submit]');
        await finish(wrapper);
        expect(wrapper.find('[data-test=finished]').exists()).toBe(true);
        const settings = JSON.parse(ct.dumpValues().find((v) => v.dataCategoryId === 1)!.value);
        expect(settings).toMatchObject({ schema: 1, revision: 2, usernamePrefix: 'gast-', slip: { heading: 'Willkommen' } });
        wrapper.unmount();
    });

    it('a re-run can swap the admin group: asks, and the old one loses its rights', async () => {
        const ct = legacyInstance();
        const first = await mountWizard(ct);
        await toStep7(first.wrapper);
        await finish(first.wrapper);
        first.wrapper.unmount();
        const before = await first.store.readAccess();
        // Version 1.0.x also gave the admin group this right.
        const accessCategory = (await ct.categories(MODULE)).find((c) => c.shorty === 'access')!.id;
        const editData = (await ct.permissionDefinitions()).get('ctradius:edit custom data')!;
        await ct.applyPermissions([{ domainType: 'group_role', domainId: 120, operation: 'save', authId: editData, dataId: [accessCategory] }]);
        expect((await ct.domainPermissions('group_role', 120)).find((r) => r.authId === editData)?.dataId).toContain(accessCategory);
        const { wrapper, store } = await mountWizard(ct);
        await wrapper.find('[data-test=kind-new] input').setValue(true);
        expect(wrapper.find('[data-test=previous-group]').text()).toContain('Technik');
        await click(wrapper, '[data-test=group-submit]');
        answerConfirm({ confirmed: true });
        await settle();
        expect(title(wrapper)).toBe('Schritt 4 von 7: WLAN-Verwalter-Gruppe');
        const access = await store.readAccess();
        if (access.state !== 'ok' || before.state !== 'ok') throw new Error(access.state);
        expect(access.value.groups.admins.groupId).not.toBe(TECHNIK);
        // Nothing is left on the old group, including the right only extension 1.0.x gave.
        const left = await ct.domainPermissions('group_role', 120);
        const keyOf = new Map([...(await ct.permissionDefinitions())].map(([k, id]) => [id, k]));
        expect(left.map((r) => keyOf.get(r.authId))).toEqual([]);
        expect(access.value.groups.guestManagers).toEqual(before.value.groups.guestManagers);
        expect(access.value.apiUser).toEqual({ personId: API_USER });
        wrapper.unmount();
    });

    it('groups changed while step 3 is open: step 4 asks about the group that is stored now', async () => {
        const ct = legacyInstance();
        const first = await mountWizard(ct);
        await toStep7(first.wrapper);
        await finish(first.wrapper);
        first.wrapper.unmount();
        const { wrapper, store } = await mountWizard(ct);
        const late = await ct.createGroup('Spontan', 2);
        // The same group for step 3, so that only the managers group changed.
        const read = await store.readAccess();
        if (read.state !== 'ok') throw new Error(read.state);
        await store.saveAccess({ groups: { admins: { groupId: TECHNIK }, guestManagers: { groupId: late } }, apiUser: { personId: API_USER } }, read.value.revision);
        await click(wrapper, '[data-test=group-submit]');
        expect(wrapper.text()).toContain('Jemand hat den Zugriff inzwischen geändert');
        expect(title(wrapper)).toBe('Schritt 3 von 7: Admin-Gruppe');
        wrapper.unmount();

        const again = await mountWizard(ct);
        await click(again.wrapper, '[data-test=group-submit]');
        await again.wrapper.find('[data-test=kind-new] input').setValue(true);
        await again.wrapper.find('[data-test=group-name]').setValue('Neue Verwalter');
        await click(again.wrapper, '[data-test=group-submit]');
        expect(plain(pendingConfirm.value!.text)).toContain(`„Spontan“ (ID ${late})`);
        again.wrapper.unmount();
    });

    it('step 4 opens only with groups read after step 3', async () => {
        const ct = legacyInstance();
        const first = await mountWizard(ct);
        await toStep7(first.wrapper);
        await finish(first.wrapper);
        first.wrapper.unmount();
        const { wrapper, store } = await mountWizard(ct);
        const late = await ct.createGroup('Spontan', 2);
        const readAccess = store.readAccess.bind(store);
        let reads = 0;
        let release = () => {};
        vi.spyOn(store, 'readAccess').mockImplementation(async () => {
            // The first read is step 3's own check, the second one loads the next step.
            if (++reads === 2) {
                await new Promise<void>((resolve) => (release = resolve));
                const read = await readAccess();
                if (read.state !== 'ok') throw new Error(read.state);
                return { ...read, value: { ...read.value, groups: { ...read.value.groups, guestManagers: { groupId: late } } } };
            }
            return readAccess();
        });
        await click(wrapper, '[data-test=group-submit]');
        expect(reads).toBe(2);
        expect(wrapper.find('[data-test=group-submit]').exists()).toBe(false);
        release();
        await settle();
        expect(title(wrapper)).toBe('Schritt 4 von 7: WLAN-Verwalter-Gruppe');
        expect(wrapper.find(`[data-test=suggestion-${late}]`).text()).toContain('bisher');
        wrapper.unmount();
    });

    it.each([
        ['admins', 'another group is chosen afterwards: step 7 names it once', false],
        ['admins', 'the same group is used in the end: step 7 says nothing', true],
        ['guestManagers', 'another group is chosen afterwards: step 7 names it once', false],
        ['guestManagers', 'the same group is used in the end: step 7 says nothing', true],
    ] as const)('%s: a change stopped twice while saving, %s', async (role, _, sameGroup) => {
        const ct = legacyInstance();
        const first = await mountWizard(ct);
        await toStep7(first.wrapper);
        await finish(first.wrapper);
        first.wrapper.unmount();
        const { wrapper, store } = await mountWizard(ct);
        const move = async () => {
            await click(wrapper, '[data-test=group-submit]');
            answerConfirm({ confirmed: true });
            await settle();
        };
        const stored = await store.readAccess();
        if (stored.state !== 'ok') throw new Error(stored.state);
        if (role === 'guestManagers') await click(wrapper, '[data-test=group-submit]');
        vi.spyOn(store, 'saveAccess').mockRejectedValueOnce(new Error('network')).mockRejectedValueOnce(new Error('network'));
        await wrapper.find('[data-test=kind-new] input').setValue(true);
        await wrapper.find('[data-test=group-name]').setValue('Verworfen');
        await move();
        await move();
        if (sameGroup) await move();
        else {
            await wrapper.find(`[data-test=suggestion-${stored.value.groups[role].groupId}] input`).setValue(true);
            await click(wrapper, '[data-test=group-submit]');
        }
        if (role === 'admins') await click(wrapper, '[data-test=group-submit]');
        await click(wrapper, '[data-test=api-user-submit]');
        await click(wrapper, '[data-test=settings-submit]');
        await finish(wrapper);
        expect(wrapper.find('[data-test=finished]').exists()).toBe(true);
        if (sameGroup) expect(wrapper.find('[data-test=leftovers]').exists()).toBe(false);
        else expect(plain(wrapper.find('[data-test=leftovers]').text()).match(/Verworfen \(ID \d+\)/g)).toHaveLength(1);
        wrapper.unmount();
    });

    it('a re-run that changes the managers group and the API user: moves the group’s rights, says that the API user keeps them, stores both, asks about the new ones', async () => {
        const ct = legacyInstance();
        const first = await mountWizard(ct);
        await toStep7(first.wrapper);
        await finish(first.wrapper);
        first.wrapper.unmount();

        const { wrapper, store } = await mountWizard(ct);
        await click(wrapper, '[data-test=group-submit]');
        await wrapper.find('[data-test=kind-new] input').setValue(true);
        await wrapper.find('[data-test=group-name]').setValue('Neue Verwalter');
        const stored = await store.readAccess();
        if (stored.state !== 'ok') throw new Error(stored.state);
        const oldRoles = (await ct.groupRoles(stored.value.groups.guestManagers.groupId)).map((r) => r.id);
        expect(plain(wrapper.find('[data-test=previous-group]').text())).toBe(
            'Nach „Weiter“ fragt der Assistent nach. Dann bekommt die neue Gruppe die Rechte sofort, und die bisherige Gruppe „WLAN-Verwalter“ verliert sie.',
        );
        await click(wrapper, '[data-test=group-submit]');
        answerConfirm({ confirmed: true });
        await settle();

        expect(title(wrapper)).toBe('Schritt 5 von 7: ct-radius-API-Nutzer');
        expect(wrapper.find('[data-test=previous-keeps]').exists()).toBe(false);
        await pickPerson(wrapper, 'Tina');
        expect(plain(wrapper.find('[data-test=previous-keeps]').text())).toBe(
            '„Radius Server“ kann die Einstellungen und die Gäste mit ihren Passwörtern weiter lesen, damit der Server weiterläuft, solange er noch das alte Token nutzt. Stelle den Server auf das Token der neuen Person um und entziehe „Radius Server“ danach unter Einstellungen → Zugriff die Rechte.',
        );
        await click(wrapper, '[data-test=api-user-submit]');
        const access = await store.readAccess();
        if (access.state !== 'ok') throw new Error(access.state);
        expect(access.value.groups.admins.groupId).toBe(TECHNIK);
        expect(access.value.apiUser).toEqual({ personId: 4 });
        expect((await ct.groupDetails(access.value.groups.guestManagers.groupId)).name).toBe('Neue Verwalter');
        expect(oldRoles).not.toEqual([]);
        for (const role of oldRoles) expect(await ct.domainPermissions('group_role', role)).toEqual([]);

        await click(wrapper, '[data-test=settings-submit]');
        const asked = await finish(wrapper);
        expect(asked.map((a) => a.subject!.name)).toEqual(['Technik', 'Neue Verwalter', 'Tina Technik']);
        // What the former managers (3 write rights, 2 to read) and the former API user (2 to read) keep would be 7; the
        // managers group of the first run has no members, so only the person is found.
        expect(wrapper.find('[data-test=finished]').text()).toContain('Die Rechteprüfung hat außerdem 2 Abweichungen gefunden.');
        wrapper.unmount();
    });
});

describe('SetupView: confirming the grants of step 7', () => {
    it('names every recipient with ID, members, role and rights before anything is granted', async () => {
        const ct = legacyInstance();
        const { wrapper, store } = await mountWizard(ct);
        await toStep7(wrapper);
        const sent = sentChanges(ct);
        await click(wrapper, '[data-test=finish]');
        expect(sent).toEqual([]);
        const asked = await finish(wrapper);
        // `finish` clicks again while the first dialog is open: that must not start a second run.
        expect(asked).toHaveLength(3);
        const access = await store.readAccess();
        if (access.state !== 'ok') throw new Error(access.state);
        const managersId = access.value.groups.guestManagers.groupId;
        const check = (what: string) => `Prüfe, ob es die richtige ${what} ist. Erst wenn du alles bestätigt hast, wird etwas vergeben.`;
        expect(asked).toEqual([
            {
                heading: 'Rechte vergeben? (1 von 3)',
                subject: { name: 'Technik', detail: `ID ${TECHNIK} · Mitgliederzahl nicht lesbar` },
                text:
                    'Diese Gruppe bekommt als Admins: ctradius:view; ctradius:view custom category auf „settings“, „access“, „guests“; ' +
                    'ctradius:view custom data auf „settings“, „access“, „guests“; ctradius:create custom data auf „guests“; ' +
                    'ctradius:edit custom data auf „settings“, „guests“; ctradius:delete custom data auf „guests“; ' +
                    `churchgroup:view group auf die WLAN-Verwalter-Gruppe „WLAN-Verwalter“ (ID ${managersId}). ${check('Gruppe')}`,
            },
            {
                heading: 'Rechte vergeben? (2 von 3)',
                subject: { name: 'WLAN-Verwalter', detail: `ID ${managersId} · Mitgliederzahl nicht lesbar` },
                text:
                    'Diese Gruppe bekommt als WLAN-Verwalter: ctradius:view; ctradius:view custom category auf „settings“, „guests“; ' +
                    'ctradius:view custom data auf „settings“, „guests“; ctradius:create custom data auf „guests“; ' +
                    `ctradius:edit custom data auf „guests“; ctradius:delete custom data auf „guests“. ${check('Gruppe')}`,
            },
            {
                heading: 'Rechte vergeben? (3 von 3)',
                subject: { name: 'Radius Server', detail: `ID ${API_USER}` },
                text:
                    'Diese Person bekommt als ct-radius-API-Nutzer: ctradius:view; ctradius:view custom category auf „settings“, „guests“; ' +
                    `ctradius:view custom data auf „settings“, „guests“. ${check('Person')}`,
            },
        ]);
        expect(sent.length).toBeGreaterThan(0);
        wrapper.unmount();
    });

    it.each([0, 1, 2])('declining dialog %i grants and saves nothing', async (declined) => {
        const ct = legacyInstance();
        const { wrapper, store } = await mountWizard(ct);
        await toStep7(wrapper);
        const sent = sentChanges(ct);
        await click(wrapper, '[data-test=finish]');
        for (let i = 0; i <= declined; i++) {
            answerConfirm({ confirmed: i < declined });
            await settle();
        }
        expect(pendingConfirm.value).toBeNull();
        expect(sent).toEqual([]);
        expect((await store.readSettings()).state).toBe('legacy');
        expect(wrapper.find('[data-test=finish]').attributes('disabled')).toBeUndefined();
        wrapper.unmount();
    });

    it('access changed while a dialog is open: grants nothing, and the next try asks about the new group', async () => {
        const ct = legacyInstance();
        const { wrapper, store } = await mountWizard(ct);
        await toStep7(wrapper);
        const sent = sentChanges(ct);
        await click(wrapper, '[data-test=finish]');
        const read = await store.readAccess();
        if (read.state !== 'ok') throw new Error(read.state);
        const { groups, apiUser, revision } = read.value;
        await store.saveAccess({ groups: { admins: groups.guestManagers, guestManagers: groups.admins }, ...(apiUser ? { apiUser } : {}) }, revision);
        while (pendingConfirm.value) {
            answerConfirm({ confirmed: true });
            await settle();
        }
        expect(sent).toEqual([]);
        expect(wrapper.text()).toContain('Jemand hat die Gruppen oder den API-Nutzer inzwischen geändert.');
        const asked = await finish(wrapper);
        expect(asked[0]!.subject!.name).toBe('WLAN-Verwalter');
        expect(wrapper.find('[data-test=finished]').exists()).toBe(true);
        wrapper.unmount();
    });

    it('access swapped by hand with the same revision while a dialog is open: grants nothing', async () => {
        const ct = legacyInstance();
        const { wrapper, store } = await mountWizard(ct);
        await toStep7(wrapper);
        const sent = sentChanges(ct);
        await click(wrapper, '[data-test=finish]');
        const read = await store.readAccess();
        if (read.state !== 'ok') throw new Error(read.state);
        const stored = ct.dumpValues().find((v) => v.value.includes('"guestManagers"'))!;
        await ct.updateValue(MODULE, stored.dataCategoryId, stored.id, JSON.stringify({ ...read.value, apiUser: { personId: 4 } }));
        while (pendingConfirm.value) {
            answerConfirm({ confirmed: true });
            await settle();
        }
        expect(sent).toEqual([]);
        expect(wrapper.text()).toContain('Jemand hat die Gruppen oder den API-Nutzer inzwischen geändert.');
        wrapper.unmount();
    });

    it('leaving the wizard while a dialog is open: a late yes grants nothing', async () => {
        const ct = legacyInstance();
        const { wrapper, store } = await mountWizard(ct);
        await toStep7(wrapper);
        const sent = sentChanges(ct);
        await click(wrapper, '[data-test=finish]');
        expect(pendingConfirm.value).not.toBeNull();
        wrapper.unmount();
        while (pendingConfirm.value) {
            answerConfirm({ confirmed: true });
            await settle();
        }
        expect(sent).toEqual([]);
        expect((await store.readSettings()).state).toBe('legacy');
    });

    it('leaving the wizard while the names load: no dialog opens later', async () => {
        const ct = legacyInstance();
        const { wrapper } = await mountWizard(ct);
        await toStep7(wrapper);
        let release = () => {};
        const info = ct.groupDetails.bind(ct);
        const details = vi.spyOn(ct, 'groupDetails').mockImplementation(async (id) => {
            await new Promise<void>((resolve) => (release = resolve));
            return info(id);
        });
        await click(wrapper, '[data-test=finish]');
        expect(details).toHaveBeenCalled();
        wrapper.unmount();
        details.mockImplementation(info);
        release();
        await settle();
        expect(pendingConfirm.value).toBeNull();
    });

    it('a recipient that can’t be read: no dialog, no grant', async () => {
        const ct = legacyInstance();
        const { wrapper } = await mountWizard(ct);
        await toStep7(wrapper);
        const sent = sentChanges(ct);
        vi.spyOn(ct, 'personLogin').mockRejectedValue(new Error('offline'));
        expect(await finish(wrapper)).toEqual([]);
        expect(sent).toEqual([]);
        expect(wrapper.text()).toContain('konnte nicht gelesen werden');
        wrapper.unmount();
    });
});

describe('SetupView: settings changed between steps 6 and 7', () => {
    it('shows the conflict, overwrites nothing, and step 6 loads the new value', async () => {
        const ct = legacyInstance();
        const { wrapper, store } = await mountWizard(ct);
        await click(wrapper, '[data-test=categories-run]');
        await wrapper.find(`[data-test=suggestion-${TECHNIK}] input`).setValue(true);
        await click(wrapper, '[data-test=group-submit]');
        await wrapper.find('[data-test=kind-new] input').setValue(true);
        await click(wrapper, '[data-test=group-submit]');
        await wrapper.find('input[role=combobox]').setValue('Radius');
        await new Promise((resolve) => setTimeout(resolve, 300));
        await settle();
        await wrapper.find('[role=option]').trigger('click');
        await click(wrapper, '[data-test=api-user-submit]');
        await click(wrapper, '[data-test=settings-submit]');
        expect(title(wrapper)).toBe('Schritt 7 von 7: Fertig');

        // A second tab finishes the wizard meanwhile.
        const read = await store.readSettings();
        if (read.state !== 'legacy') throw new Error(read.state);
        await store.saveSettings({ ...read.value, guestSSID: 'Anderer Tab', slip: {} }, null);

        await finish(wrapper);
        expect(wrapper.find('[data-test=finished]').exists()).toBe(false);
        expect(wrapper.text()).toContain('Jemand hat die Einstellungen geändert, seit du Schritt 6 geöffnet hast. Es wurde nichts überschrieben.');
        const after = await store.readSettings();
        expect(after.state === 'ok' && after.value.guestSSID).toBe('Anderer Tab');

        await click(wrapper, '[data-test=reload-settings]');
        expect(title(wrapper)).toBe('Schritt 6 von 7: Gäste & VLANs & Zettel');
        expect((wrapper.find('[data-test=ssid]').element as HTMLInputElement).value).toBe('Anderer Tab');
        await click(wrapper, '[data-test=settings-submit]');
        await finish(wrapper);
        expect(wrapper.find('[data-test=finished]').exists()).toBe(true);
        const final = await store.readSettings();
        expect(final.state === 'ok' && final.value.revision).toBe(2);
        wrapper.unmount();
    });
});

describe('SetupView: resuming', () => {
    it('a stored admin group that was deleted is chosen again; the stored managers group is kept', async () => {
        const ct = legacyInstance();
        const first = await mountWizard(ct);
        await click(first.wrapper, '[data-test=categories-run]');
        await first.wrapper.find(`[data-test=suggestion-${TECHNIK}] input`).setValue(true);
        await click(first.wrapper, '[data-test=group-submit]');
        await first.wrapper.find('[data-test=kind-new] input').setValue(true);
        await click(first.wrapper, '[data-test=group-submit]');
        first.wrapper.unmount();
        const before = await first.store.readAccess();
        if (before.state !== 'ok') throw new Error(before.state);
        await ct.deleteGroup(TECHNIK);

        const { wrapper, store } = await mountWizard(ct);
        expect(title(wrapper)).toBe('Schritt 3 von 7: Admin-Gruppe');
        await wrapper.find('[data-test=kind-new] input').setValue(true);
        await click(wrapper, '[data-test=group-submit]');
        expect(title(wrapper)).toBe('Schritt 4 von 7: WLAN-Verwalter-Gruppe');
        await click(wrapper, '[data-test=group-submit]');
        expect(title(wrapper)).toBe('Schritt 5 von 7: ct-radius-API-Nutzer');
        const after = await store.readAccess();
        if (after.state !== 'ok') throw new Error(after.state);
        expect(after.value.groups.guestManagers).toEqual(before.value.groups.guestManagers);
        expect(after.value.groups.admins.groupId).not.toBe(TECHNIK);
        // The new admin group has the operator as its first member.
        expect(ct.memberRoles(after.value.groups.admins.groupId).map((m) => m.personId)).toEqual([OPERATOR]);
        expect(wrapper.text()).toContain('In ChurchTools angelegt');
        wrapper.unmount();
    });
});

describe('SetupView: requirements', () => {
    it('someone who is no operator sees step 1 with what is missing', async () => {
        const ct = legacyInstance();
        ct.setPermissions({ ...OPERATOR_RIGHTS, view: false });
        const { wrapper } = await mountWizard(ct);
        expect(title(wrapper)).toBe('Schritt 1 von 7: Voraussetzungen');
        expect(wrapper.text()).toContain('view');
        wrapper.unmount();
    });
});
