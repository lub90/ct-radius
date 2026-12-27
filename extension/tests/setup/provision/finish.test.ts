import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChurchToolsKv, CtForbiddenError, type PermissionChange } from 'ct-utils';
import { saveApiUser } from '@/setup/provision/api-user';
import { grantOperator } from '@/setup/provision/categories';
import { finishSetup, RightsMissingError, type SettingsInput } from '@/setup/provision/finish';
import type { Access } from '@/model/schemas';
import { AccessChangedError } from '@/setup/group-change';
import { writeAccess } from '@/setup/provision/groups';
import { ConflictError, RadiusStore } from '@/store/repository';
import { ADMINS, API_USER, IDS, MANAGERS, OPERATOR, OTHER, instance, notOk } from '../rights-fixture';

const MODULE = 7;
/** A settings value as ct-radius wrote it before the rework (fields of f055c96). */
const LEGACY = { allowedVlans: [{ id: 0, name: 'guest' }], defaultVlan: 0, vlanRequired: false, passwordLength: 8, usernameLength: 6, usernamePrefix: 'g-', guestSSID: 'guest' };
const INPUT: SettingsInput = { ...LEGACY, specialChars: '!?', slip: { heading: 'Willkommen' } };
/** Step 6 loaded the legacy value: no revision. */
const DRAFT = { values: INPUT, expected: null };

async function setup(opts: { apiUser?: boolean } = {}) {
    const ct = instance();
    await grantOperator(ct, OPERATOR, IDS);
    const legacy = await ct.createValue(MODULE, IDS.categories.settings, JSON.stringify(LEGACY));
    const store = new RadiusStore(new ChurchToolsKv(ct, 'ctradius'));
    await writeAccess(store, { groups: { admins: { groupId: ADMINS }, guestManagers: { groupId: MANAGERS } } });
    if (opts.apiUser !== false) await saveApiUser(store, API_USER);
    const log: string[] = [];
    const sent: PermissionChange[] = [];
    const apply = ct.applyPermissions.bind(ct);
    vi.spyOn(ct, 'applyPermissions').mockImplementation(async (c) => {
        log.push('grant');
        sent.push(...c);
        return apply(c);
    });
    const update = ct.updateValue.bind(ct);
    vi.spyOn(ct, 'updateValue').mockImplementation(async (...args) => {
        log.push(`write:${args[1]}`);
        return update(...args);
    });
    return { ct, store, legacy, log, sent };
}

const access = async (store: RadiusStore): Promise<Access> => {
    const r = await store.readAccess();
    if (r.state !== 'ok') throw new Error(r.state);
    return r.value;
};

afterEach(() => vi.useRealTimers());

describe('finishSetup', () => {
    it('grants the whole table (save only), the check is clean, then writes settings with schema last, in place', async () => {
        const { ct, store, legacy, log, sent } = await setup();
        const result = await finishSetup(ct, store, MODULE, DRAFT, await access(store));
        expect(sent.length).toBeGreaterThan(0);
        expect(sent.every((c) => c.operation === 'save')).toBe(true);
        expect(notOk(result.findings)).toEqual([]);
        // Settings are the last write, after every grant.
        expect(log.at(-1)).toBe(`write:${IDS.categories.settings}`);
        expect(log.filter((x) => x.startsWith('write')).length).toBe(1);
        const stored = (await ct.values(MODULE, IDS.categories.settings));
        expect(stored).toHaveLength(1);
        expect(stored[0]!.id).toBe(legacy.id);
        expect(JSON.parse(stored[0]!.value)).toEqual({ ...INPUT, schema: 1, revision: 1 });
        expect(result.settings.schema).toBe(1);
    });

    it('a second run grants again (idempotent) and saves with the loaded revision', async () => {
        const { ct, store } = await setup();
        await finishSetup(ct, store, MODULE, DRAFT, await access(store));
        const again = await finishSetup(ct, store, MODULE, { values: { ...INPUT, guestSSID: 'neu' }, expected: 1 }, await access(store));
        expect(again.settings).toMatchObject({ revision: 2, guestSSID: 'neu' });
        expect(notOk(again.findings)).toEqual([]);
    });

    it('settings changed between steps 6 and 7 (a second tab finished): ConflictError before any grant, nothing overwritten', async () => {
        const { ct, store, log } = await setup();
        await store.saveSettings({ ...INPUT, guestSSID: 'anderer Tab' }, null); // the other tab writes revision 1
        await expect(finishSetup(ct, store, MODULE, DRAFT, await access(store))).rejects.toBeInstanceOf(ConflictError);
        expect(log).toEqual(['write:1']); // only the other tab's write
        const read = await store.readSettings();
        expect(read.state === 'ok' && read.value.guestSSID).toBe('anderer Tab');
    });

    it('an admin saving the settings between steps 6 and 7 (revision moved on): ConflictError, nothing overwritten', async () => {
        const { ct, store } = await setup();
        await finishSetup(ct, store, MODULE, DRAFT, await access(store)); // revision 1, step 6 of a re-run loads it
        await store.saveSettings({ ...INPUT, guestSSID: 'Admin' }, 1); // revision 2
        const save = vi.spyOn(store, 'saveSettings');
        await expect(finishSetup(ct, store, MODULE, { values: { ...INPUT, guestSSID: 'Wizard' }, expected: 1 }, await access(store))).rejects.toBeInstanceOf(ConflictError);
        expect(save).not.toHaveBeenCalled();
        const read = await store.readSettings();
        expect(read.state === 'ok' && read.value.guestSSID).toBe('Admin');
    });

    it('a change racing the final save is refused by the save itself', async () => {
        const { ct, store } = await setup();
        const check = ct.permissionHolders.bind(ct);
        let raced = false;
        // Right after the grants (during the check), someone else writes the settings.
        vi.spyOn(ct, 'permissionHolders').mockImplementation(async (...args) => {
            if (!raced) {
                raced = true;
                await store.saveSettings({ ...INPUT, guestSSID: 'Rennen' }, null);
            }
            return check(...args);
        });
        await expect(finishSetup(ct, store, MODULE, DRAFT, await access(store))).rejects.toBeInstanceOf(ConflictError);
        const read = await store.readSettings();
        expect(read.state === 'ok' && read.value.guestSSID).toBe('Rennen');
    });

    it('rights that do not arrive stop it before settings are written', async () => {
        vi.useFakeTimers();
        const { ct, store, log } = await setup();
        vi.mocked(ct.applyPermissions).mockImplementation(async () => void log.push('grant')); // 204, ignored
        const done = finishSetup(ct, store, MODULE, DRAFT, await access(store)).catch((e: unknown) => e);
        await vi.advanceTimersByTimeAsync(7000);
        const error = await done;
        expect(error).toBeInstanceOf(RightsMissingError);
        expect((error as RightsMissingError).findings.some((f) => f.kind === 'missing')).toBe(true);
        expect(log.some((x) => x.startsWith('write'))).toBe(false);
        expect((await store.readSettings()).state).toBe('legacy');
    });

    it('a 403 right after the operator got the rights (rights cache): the grants are tried again', async () => {
        vi.useFakeTimers();
        const { ct, store } = await setup();
        vi.mocked(ct.applyPermissions).mockRejectedValueOnce(new CtForbiddenError());
        const done = finishSetup(ct, store, MODULE, DRAFT, await access(store)).catch((e: unknown) => e);
        await vi.runAllTimersAsync();
        expect(await done).toMatchObject({ settings: { revision: 1 } });
    });

    it('access changed since the grants were confirmed: nothing is granted or written', async () => {
        const { ct, store, log } = await setup();
        const confirmed = await access(store);
        await writeAccess(store, { groups: { admins: { groupId: OTHER }, guestManagers: { groupId: MANAGERS } } });
        log.length = 0;
        await expect(finishSetup(ct, store, MODULE, DRAFT, confirmed)).rejects.toBeInstanceOf(AccessChangedError);
        expect(log).toEqual([]);
    });

    it.each([
        ['admin group', (v: Access): Access => ({ ...v, groups: { ...v.groups, admins: { groupId: OTHER } } })],
        ['managers group', (v: Access): Access => ({ ...v, groups: { ...v.groups, guestManagers: { groupId: OTHER } } })],
        ['API user', (v: Access): Access => ({ ...v, apiUser: { personId: 4 } })],
        ['API user (removed)', ({ schema, revision, groups }: Access): Access => ({ schema, revision, groups })],
    ])('another %s stored with the confirmed revision: nothing is granted or written', async (_, change) => {
        const { ct, store, log } = await setup();
        const confirmed = await access(store);
        const [stored] = await ct.values(MODULE, IDS.categories.access);
        await ct.updateValue(MODULE, IDS.categories.access, stored!.id, JSON.stringify(change(confirmed)));
        expect((await access(store)).revision).toBe(confirmed.revision);
        log.length = 0;
        await expect(finishSetup(ct, store, MODULE, DRAFT, confirmed)).rejects.toBeInstanceOf(AccessChangedError);
        expect(log).toEqual([]);
    });

    it('without an API user in access nothing is granted or written', async () => {
        const { ct, store, log } = await setup({ apiUser: false });
        await expect(finishSetup(ct, store, MODULE, DRAFT, await access(store))).rejects.toThrow('API user');
        expect(log).toEqual([]);
    });
});
