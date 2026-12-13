// Adapted from ct-pass-store extension/src/setup/provision/categories.test.ts (three categories, no marker)
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CtForbiddenError, type CtValue, type Permissions } from 'ct-utils';
import { createFakeChurchTools } from 'ct-utils/fake';
import { ensureCategories, grantOperator, OperatorRightsNotEffectiveError } from '@/setup/provision/categories';
import { CATEGORY_NAMES } from '@/setup/rights';

const NO_RIGHTS: Permissions = {
    view: true, 'create custom category': true, 'view custom category': [], 'edit custom category': [], 'delete custom category': [],
    'view custom data': [], 'create custom data': [], 'edit custom data': [], 'delete custom data': [],
};
const OPERATOR = 1;
const MODULE = 7;

function instance(existing: { id: number; name: string }[] = [], values: CtValue[] = []) {
    return createFakeChurchTools({
        moduleKey: 'ctradius',
        moduleId: MODULE,
        currentPersonId: OPERATOR,
        persons: [{ id: OPERATOR, firstName: 'Olga', lastName: 'Operator' }],
        groups: [],
        categories: existing.map((c) => ({ ...c, shorty: c.name })),
        values,
        permissions: NO_RIGHTS,
        superAdminIds: [OPERATOR],
    });
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('ensureCategories', () => {
    it('creates only the missing ones (name = shorty) and never touches the values of existing ones', async () => {
        const values = [
            { id: 1, dataCategoryId: 11, value: '{"usernamePrefix":"g-"}' },
            { id: 2, dataCategoryId: 13, value: '{"username":"g-1"}' },
        ];
        const ct = instance([{ id: 11, name: 'settings' }, { id: 13, name: 'guests' }], values);
        const create = vi.spyOn(ct, 'createCategory');
        const write = [vi.spyOn(ct, 'createValue'), vi.spyOn(ct, 'updateValue'), vi.spyOn(ct, 'deleteValue')];
        const { ids, created } = await ensureCategories(ct, MODULE);
        expect(created).toEqual(['access']);
        expect(create.mock.calls.map(([, c]) => c)).toEqual([{ name: 'access', shorty: 'access' }]);
        expect(ids.settings).toBe(11);
        expect(ids.guests).toBe(13);
        expect(new Set(Object.values(ids)).size).toBe(3);
        for (const spy of write) expect(spy).not.toHaveBeenCalled();
        expect(ct.dumpValues()).toEqual(values);
    });

    it('creates all three on an empty instance, and a second run creates nothing', async () => {
        const ct = instance();
        const first = await ensureCategories(ct, MODULE);
        expect(first.created).toEqual([...CATEGORY_NAMES]);
        const create = vi.spyOn(ct, 'createCategory');
        const second = await ensureCategories(ct, MODULE);
        expect(second).toEqual({ ids: first.ids, created: [] });
        expect(create).not.toHaveBeenCalled();
        expect((await ct.categories(MODULE)).map((c) => c.shorty).sort()).toEqual(['access', 'guests', 'settings']);
    });

    it('first lets the operator see every category (view custom category, -1), so hidden ones are reused', async () => {
        const ct = instance([{ id: 11, name: 'settings' }]);
        // The operator can't see `settings` before the grant: without it a second `settings` would be created.
        expect(await ct.categories(MODULE)).toEqual([]);
        const sent = vi.spyOn(ct, 'applyPermissions');
        const { ids } = await ensureCategories(ct, MODULE);
        expect(ids.settings).toBe(11);
        const changes = sent.mock.calls[0]![0];
        expect(changes).toEqual([{ domainType: 'person', domainId: OPERATOR, operation: 'save', authId: expect.any(Number), dataId: [-1] }]);
    });

    it('does not swallow the 403 of a missing "create custom category"', async () => {
        const ct = instance();
        vi.spyOn(ct, 'createCategory').mockRejectedValue(new CtForbiddenError('Missing right', 'create custom category'));
        await expect(ensureCategories(ct, MODULE)).rejects.toBeInstanceOf(CtForbiddenError);
    });
});

describe('grantOperator', () => {
    it('grants the operator O1 on all three in one bulk save, then they can read and write every category', async () => {
        const ct = instance();
        const { ids } = await ensureCategories(ct, MODULE);
        const sent = vi.spyOn(ct, 'applyPermissions');
        await grantOperator(ct, OPERATOR, { catalog: await ct.permissionDefinitions(), categories: ids });
        expect(sent).toHaveBeenCalledTimes(1);
        expect(sent.mock.calls[0]![0].every((c) => c.operation === 'save' && c.domainType === 'person' && c.domainId === OPERATOR)).toBe(true);
        const p = await ct.globalPermissions();
        for (const key of ['view custom category', 'view custom data', 'create custom data', 'edit custom data', 'delete custom data'] as const) {
            expect([...p[key]].sort()).toEqual(Object.values(ids).sort());
        }
    });

    it('throws a named error when O1 does not become effective', async () => {
        const ct = instance();
        const { ids } = await ensureCategories(ct, MODULE);
        vi.spyOn(ct, 'applyPermissions').mockResolvedValue(undefined); // ChurchTools answered 204 and ignored it
        const done = grantOperator(ct, OPERATOR, { catalog: await ct.permissionDefinitions(), categories: ids }).catch((e: unknown) => e);
        await vi.advanceTimersByTimeAsync(7000);
        expect(await done).toBeInstanceOf(OperatorRightsNotEffectiveError);
    });
});
