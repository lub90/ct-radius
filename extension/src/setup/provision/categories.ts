// Adapted from ct-pass-store extension/src/setup/provision/categories.ts (three categories, shorty = name, no marker)
import type { CtApi, OriginEntry, PermissionChange } from 'ct-utils';
import { EXTENSION_KEY } from '@/config';
import { authIdOf, CATEGORY_NAMES, dataIdsOf, rowsFor, type CategoryName, type RightIds } from '../rights';
import { withRightsRetry } from './retry';

/** O1 did not become effective: the operator can't read or write the categories. Names the rights. */
export class OperatorRightsNotEffectiveError extends Error {
    readonly missing: string[];
    constructor(missing: string[]) {
        super(`The operator's rights are not effective after granting them: ${missing.join(', ')}`);
        this.name = 'OperatorRightsNotEffectiveError';
        this.missing = missing;
    }
}

const notEffective = (error: unknown) => error instanceof OperatorRightsNotEffectiveError;

/**
 * Lets the operator see every category of the module, also those they couldn't see so far (an existing installation,
 * an interrupted run): `view custom category` with `-1` (all), a `save` to their own person, read back from the
 * person's own grants. Without it a category that exists but is hidden would be created a second time.
 */
export async function seeAllCategories(ct: CtApi): Promise<void> {
    const operatorId = (await ct.whoami()).id;
    const authId = authIdOf({ module: EXTENSION_KEY, key: 'view custom category' }, await ct.permissionDefinitions());
    await ct.applyPermissions([{ domainType: 'person', domainId: operatorId, operation: 'save', authId, dataId: [-1] }]);
    await withRightsRetry(
        async () => {
            const row = (await ct.domainPermissions('person', operatorId)).find((r) => r.authId === authId);
            if (!row?.dataId?.includes(-1)) throw new OperatorRightsNotEffectiveError(['view custom category']);
        },
        undefined,
        notEffective,
    );
}

/**
 * Creates the missing ones of `settings`, `access` and `guests` (spec 8.5 step 2; name and shorty are the same) and
 * returns the IDs of all three. Existing categories and their values are never touched. Lists again right before each
 * create, so a category that appeared meanwhile is reused. Needs `create custom category`; the 403 is the caller's.
 */
export async function ensureCategories(ct: CtApi, moduleId: number): Promise<{ ids: Record<CategoryName, number>; created: CategoryName[] }> {
    await seeAllCategories(ct);
    const ids: Partial<Record<CategoryName, number>> = {};
    const created: CategoryName[] = [];
    let known = await ct.categories(moduleId);
    for (const name of CATEGORY_NAMES) {
        let id = known.find((c) => c.name === name)?.id;
        if (id === undefined) {
            known = await ct.categories(moduleId);
            id = known.find((c) => c.name === name)?.id;
        }
        if (id === undefined) {
            id = (await ct.createCategory(moduleId, { name, shorty: name })).id;
            created.push(name);
        }
        ids[name] = id;
    }
    return { ids: ids as Record<CategoryName, number>, created };
}

/** An own grant (not just `superAdmin`, which gives none of the module's rights) covering every ID of `wanted`. */
function holdsOwn(entry: OriginEntry | undefined, wanted: number[]): boolean {
    const value = entry?.effectiveValue;
    if (!entry || !entry.originTypes.some((t) => t !== 'superAdmin') || !Array.isArray(value)) return false;
    return value.includes(-1) || wanted.every((id) => value.includes(id));
}

/** The `save` changes that give the operator O1 (one per right, the category IDs merged). */
export function operatorChanges(operatorId: number, ids: Pick<RightIds, 'catalog' | 'categories'>): PermissionChange[] {
    const merged = new Map<number, number[]>();
    for (const row of rowsFor('operator')) {
        const authId = authIdOf(row, ids.catalog);
        merged.set(authId, [...new Set([...(merged.get(authId) ?? []), ...(dataIdsOf(row, ids) ?? [])])]);
    }
    return [...merged].map(([authId, dataId]) => ({ domainType: 'person', domainId: operatorId, operation: 'save', authId, dataId }));
}

/**
 * Grants the operator O1 (all custom-data rights on the three categories) with one bulk `save` to their own person,
 * then reads their own grants back (ChurchTools answers 204 for what it ignores and caches rights for a few seconds).
 * The wizard needs it to read `settings` and write `access` and `settings`; the rights check never reports O1 for an
 * operator. Still not effective after the waits: `OperatorRightsNotEffectiveError`.
 */
export async function grantOperator(ct: CtApi, operatorId: number, ids: Pick<RightIds, 'catalog' | 'categories'>): Promise<void> {
    await ct.applyPermissions(operatorChanges(operatorId, ids));
    await withRightsRetry(
        async () => {
            const origins = await ct.permissionOrigins(operatorId);
            const missing = rowsFor('operator')
                .filter((row) => !holdsOwn(origins.find((o) => o.authId === authIdOf(row, ids.catalog)), dataIdsOf(row, ids) ?? []))
                .map((row) => row.key);
            if (missing.length > 0) throw new OperatorRightsNotEffectiveError([...new Set(missing)]);
        },
        undefined,
        notEffective,
    );
}

/** The IDs of the three categories, read fresh before a write step; one the operator can't see is an error. */
export async function categoryIds(ct: CtApi, moduleId: number): Promise<Record<CategoryName, number>> {
    const listed = await ct.categories(moduleId);
    const ids = {} as Record<CategoryName, number>;
    for (const name of CATEGORY_NAMES) {
        const id = listed.find((c) => c.name === name)?.id;
        if (id === undefined) throw new Error(`Category ${name} is missing`);
        ids[name] = id;
    }
    return ids;
}
