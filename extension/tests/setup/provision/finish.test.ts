import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChurchToolsKv, type PermissionChange } from 'ct-utils';
import { saveApiUser } from '@/setup/provision/api-user';
import { grantOperator } from '@/setup/provision/categories';
import { finishSetup, RightsMissingError, type SettingsInput } from '@/setup/provision/finish';
import { writeAccess } from '@/setup/provision/groups';
import { RadiusStore } from '@/store/repository';
import { ADMINS, API_USER, IDS, MANAGERS, OPERATOR, instance, notOk } from '../rights-fixture';

const MODULE = 7;
/** A settings value as ct-radius wrote it before the rework (fields of f055c96). */
const LEGACY = { allowedVlans: [{ id: 0, name: 'guest' }], defaultVlan: 0, vlanRequired: false, passwordLength: 8, usernameLength: 6, usernamePrefix: 'g-', guestSSID: 'guest' };
const INPUT: SettingsInput = { ...LEGACY, specialChars: '!?', slip: { heading: 'Willkommen' } };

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

afterEach(() => vi.useRealTimers());

describe('finishSetup', () => {
    it('grants the whole table (save only), the check is clean, then writes settings with schema last, in place', async () => {
        const { ct, store, legacy, log, sent } = await setup();
        const result = await finishSetup(ct, store, MODULE, INPUT);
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
        await finishSetup(ct, store, MODULE, INPUT);
        const again = await finishSetup(ct, store, MODULE, { ...INPUT, guestSSID: 'neu' });
        expect(again.settings).toMatchObject({ revision: 2, guestSSID: 'neu' });
        expect(notOk(again.findings)).toEqual([]);
    });

    it('rights that do not arrive stop it before settings are written', async () => {
        vi.useFakeTimers();
        const { ct, store, log } = await setup();
        vi.mocked(ct.applyPermissions).mockImplementation(async () => void log.push('grant')); // 204, ignored
        const done = finishSetup(ct, store, MODULE, INPUT).catch((e: unknown) => e);
        await vi.advanceTimersByTimeAsync(7000);
        const error = await done;
        expect(error).toBeInstanceOf(RightsMissingError);
        expect((error as RightsMissingError).findings.some((f) => f.kind === 'missing')).toBe(true);
        expect(log.some((x) => x.startsWith('write'))).toBe(false);
        expect((await store.readSettings()).state).toBe('legacy');
    });

    it('without an API user in access nothing is granted or written', async () => {
        const { ct, store, log } = await setup({ apiUser: false });
        await expect(finishSetup(ct, store, MODULE, INPUT)).rejects.toThrow('API user');
        expect(log).toEqual([]);
    });
});
