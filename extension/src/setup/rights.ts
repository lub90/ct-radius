// Adapted from ct-pass-store extension/src/setup/rights.ts
import type { PermissionCatalog, PermissionChange } from 'ct-utils';

/**
 * The rights the extension grants, as data (spec section 5). The wizard grants them, the rights check compares real
 * rights with them, the access page reads them. Nothing else is ever granted.
 */

/** The module's three categories. */
export type CategoryName = 'settings' | 'access' | 'guests';
export const CATEGORY_NAMES: readonly CategoryName[] = ['settings', 'access', 'guests'];

export type RightHolder = 'admins' | 'guestManagers' | 'apiUser' | 'operator';

/** What a right applies to: categories, the managers group, or nothing (a flag). */
export type RightTarget = CategoryName[] | 'managersGroup' | null;

/** One right of one row. A row of the spec with several rights is several entries with the same `id`. */
export interface RightRow {
    id: string;
    holder: RightHolder;
    /** ChurchTools module key; together with `key` the catalog entry `"module:key"`. */
    module: string;
    key: string;
    on: RightTarget;
}

const MODULE = 'ctradius';
const ALL: CategoryName[] = [...CATEGORY_NAMES];
const VIEW_DATA = ['view custom category', 'view custom data'] as const;
const WRITE_DATA = ['create custom data', 'edit custom data', 'delete custom data'] as const;

const rows = (id: string, holder: RightHolder, keys: readonly string[], on: CategoryName[]): RightRow[] =>
    keys.map((key) => ({ id, holder, module: MODULE, key, on }));

export const RIGHTS: readonly RightRow[] = Object.freeze([
    // A1-A4: admins
    { id: 'A1', holder: 'admins', module: MODULE, key: 'view', on: null },
    ...rows('A2', 'admins', VIEW_DATA, ALL),
    ...rows('A3', 'admins', WRITE_DATA, ['guests']),
    // `access` is changed by the operator only (setup wizard, "Gruppe ändern")
    ...rows('A3', 'admins', ['edit custom data'], ['settings']),
    { id: 'A4', holder: 'admins', module: 'churchgroup', key: 'view group', on: 'managersGroup' },
    // M1-M3: WiFi managers, no right on `access`
    { id: 'M1', holder: 'guestManagers', module: MODULE, key: 'view', on: null },
    ...rows('M2', 'guestManagers', VIEW_DATA, ['settings', 'guests']),
    ...rows('M3', 'guestManagers', WRITE_DATA, ['guests']),
    // R0/R1: the ct-radius API user (a person), read only; module view per ruling R5 (docs/testing.md)
    { id: 'R0', holder: 'apiUser', module: MODULE, key: 'view', on: null },
    ...rows('R1', 'apiUser', VIEW_DATA, ['settings', 'guests']),
    // O1: the operator; listed so the check doesn't report it; the wizard grants it to the operator (ruling R12)
    ...rows('O1', 'operator', [...VIEW_DATA, ...WRITE_DATA], ALL),
] satisfies RightRow[]);

/**
 * Rights an earlier version granted and the table no longer has. Never granted; "Gruppe ändern" takes them from the
 * old group like the table's own.
 */
export const FORMER_RIGHTS: readonly RightRow[] = Object.freeze([
    // Extension 1.0.x: admins could change `access`
    ...rows('A3', 'admins', ['edit custom data'], ['access']),
]);

/** The instance's IDs the table refers to. */
export interface RightIds {
    catalog: PermissionCatalog;
    categories: Record<CategoryName, number>;
    managersGroupId?: number;
}

export type GrantTarget = { kind: 'person'; personId: number } | { kind: 'group'; roleIds: number[] };

export const rowsFor = (holder: RightHolder): RightRow[] => RIGHTS.filter((r) => r.holder === holder);
export const rightKey = (row: Pick<RightRow, 'module' | 'key'>): string => `${row.module}:${row.key}`;

/** The data IDs a row needs on this instance (`undefined` for a flag). Throws when an ID is unknown. */
export function dataIdsOf(row: RightRow, ids: RightIds): number[] | undefined {
    const on = row.on;
    if (on === null) return undefined;
    if (on === 'managersGroup') return [required(ids.managersGroupId, 'managersGroup')];
    return on.map((name) => required(ids.categories[name], name));
}

function required(id: number | undefined, what: string): number {
    if (id === undefined) throw new Error(`The ${what} ID is not known yet`);
    return id;
}

/** The auth ID of a row, looked up in the catalog (never hard-coded). Throws when the catalog doesn't have it. */
export function authIdOf(row: Pick<RightRow, 'module' | 'key'>, catalog: PermissionCatalog): number {
    const authId = catalog.get(rightKey(row));
    if (authId === undefined) throw new Error(`The rights catalog has no ${rightKey(row)}`);
    return authId;
}

/** Who may hold rights on which kind of target: the groups' rows go to roles, the API user's rows to one person. */
const GROUP_HOLDERS: readonly RightHolder[] = ['admins', 'guestManagers'];
const PERSON_HOLDERS: readonly RightHolder[] = ['apiUser'];

const validId = (id: unknown): id is number => typeof id === 'number' && Number.isSafeInteger(id) && id > 0;

/**
 * The bulk changes that grant a holder's rights to a target, all `save`. One entry per (domain, right): rights that
 * apply to several rows are merged into one `dataId` list. A group gets every right on every role. Throws before
 * anything is returned when an ID is missing or the holder doesn't fit the target (the operator's rights are granted by `grantOperator`).
 */
export function changesFor(holder: 'admins' | 'guestManagers', target: { kind: 'group'; roleIds: number[] }, ids: RightIds): PermissionChange[];
export function changesFor(holder: 'apiUser', target: { kind: 'person'; personId: number }, ids: RightIds): PermissionChange[];
export function changesFor(holder: RightHolder, target: GrantTarget, ids: RightIds): PermissionChange[] {
    const kind = (target as { kind?: unknown } | null)?.kind;
    const fits = (GROUP_HOLDERS.includes(holder) && kind === 'group') || (PERSON_HOLDERS.includes(holder) && kind === 'person');
    if (!fits) throw new Error(`Rights of ${String(holder)} can't be granted to a ${String(kind)}`);
    const domains =
        target.kind === 'person'
            ? [{ domainType: 'person' as const, domainId: target.personId }]
            : target.roleIds.map((domainId) => ({ domainType: 'group_role' as const, domainId }));
    if (domains.length === 0) throw new Error(`The group of ${holder} has no role to grant its rights to`);
    for (const { domainId } of domains) if (!validId(domainId)) throw new Error(`Not a person or role ID: ${String(domainId)}`);

    const merged = new Map<number, number[] | undefined>();
    for (const row of rowsFor(holder)) {
        const authId = authIdOf(row, ids.catalog);
        const data = dataIdsOf(row, ids);
        const before = merged.get(authId);
        merged.set(authId, data === undefined ? before : [...new Set([...(before ?? []), ...data])]);
    }
    return domains.flatMap(({ domainType, domainId }) =>
        [...merged].map(([authId, dataId]): PermissionChange => ({ domainType, domainId, operation: 'save', authId, ...(dataId === undefined ? {} : { dataId }) })),
    );
}
