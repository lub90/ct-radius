// Adapted from ct-pass-store extension/src/setup/check-rights.ts
import { CtHttpError, NotAuthenticatedError, type CtApi, type DomainRight, type Holder, type PermissionChange, type PermissionDomain } from 'ct-utils';
import type { Access } from '@/model/schemas';
import { CATEGORY_NAMES, rightKey, rowsFor, type CategoryName, type RightIds } from './rights';

/**
 * The rights check (spec sections 5 and 8.6): `checkRights` is pure and compares what `loadRightsInput` read from
 * ChurchTools with the rights table. Nothing is changed here; repairing (`repairChanges`, grant only) and revoking one
 * extra right (`revokeOne`, an explicit click) live in `repair.ts`.
 */

/** A part that couldn't be read (403, network, …): its rows are `unknown`, never `ok`. */
export type Unknown = 'unknown';

export type TableHolder = 'admins' | 'guestManagers' | 'apiUser';

/** A holder outside the table, by the domain it holds the right through (`statusId` for a status grant). */
export interface OtherHolder {
    personId?: number;
    groupId?: number;
    roleId?: number;
    statusId?: number;
    /** Display name: the person's or the group's (with the role's in brackets); `''` when the holder isn't known. */
    name: string;
}

export interface RightsFinding {
    kind: 'ok' | 'missing' | 'extra' | 'unknown' | 'group-missing';
    holder: TableHolder | OtherHolder;
    /** `"module:key"`; `''` for `group-missing`. */
    right: string;
    category?: CategoryName;
    /** For a table group's row: the role it is about (rights go to every role of the group). */
    roleId?: number;
    /** Only for `extra`: `operation: 'delete'` with exactly the selection that gives this right. */
    revoke?: PermissionChange;
}

export interface RoleInput {
    roleId: number;
    rights: DomainRight[] | Unknown;
}

export interface GroupInput {
    groupId: number;
    /** `missing`: ChurchTools answered 404 (the group was deleted). */
    state: 'present' | 'missing' | Unknown;
    roles: RoleInput[] | Unknown;
}

export interface ApiUserInput {
    personId: number;
    /** The rights granted directly to the person (the wizard grants R0/R1 there). */
    rights: DomainRight[] | Unknown;
}

/** The persons who hold one right on one category, with the domains they hold it through. */
export interface HolderList {
    right: string;
    category: CategoryName;
    holders: Holder[] | Unknown;
}

/** The direct rights of a domain outside the table that someone holds a checked right through. */
export interface DomainInput {
    domainType: PermissionDomain;
    domainId: number;
    /** For a group role: its group (from the holder's source). Without it the role's entitlement can't be decided. */
    groupId?: number;
    rights: DomainRight[] | Unknown;
}

export interface RightsInput {
    ids: RightIds;
    groups: { admins: GroupInput; guestManagers: GroupInput };
    /** `null`: `access` names no API user yet. */
    apiUser: ApiUserInput | null;
    /** Persons with operator status; the rights O1 lists aren't reported for them. */
    operatorIds: number[];
    holderLists: HolderList[];
    domains: DomainInput[];
    names: { persons: Record<number, string>; groups: Record<number, string>; roles: Record<number, string>; statuses: Record<number, string> };
}

const MODULE = 'ctradius';
const WRITE_KEYS = ['create custom data', 'edit custom data', 'delete custom data'] as const;
/** Changing or deleting a category itself, with everything in it. The table gives these to nobody. */
const CATEGORY_KEYS = ['edit custom category', 'delete custom category'] as const;
/** The rights whose holders outside the table are reported (spec 8.6): the data of any category, and the category itself. */
export const EXTRA_RIGHTS: readonly { key: string; category: CategoryName }[] = [
    ...WRITE_KEYS.flatMap((key) => CATEGORY_NAMES.map((category) => ({ key, category }))),
    ...CATEGORY_NAMES.map((category) => ({ key: 'view custom data', category })),
    ...CATEGORY_KEYS.flatMap((key) => CATEGORY_NAMES.map((category) => ({ key, category }))),
];

/** One right of the table on one data ID (or a flag), for one holder. */
interface Unit {
    right: string;
    authId: number | undefined;
    category?: CategoryName;
    /** `undefined` for a flag; `null` when the ID isn't known on this instance. */
    dataId: number | undefined | null;
}

function unitsOf(holder: TableHolder, ids: RightIds): Unit[] {
    return rowsFor(holder).flatMap((row): Unit[] => {
        const base = { right: rightKey(row), authId: ids.catalog.get(rightKey(row)) };
        if (row.on === null) return [{ ...base, dataId: undefined }];
        if (row.on === 'managersGroup') return [{ ...base, dataId: ids.managersGroupId ?? null }];
        return row.on.map((category) => ({ ...base, category, dataId: ids.categories[category] ?? null }));
    });
}

const holds = (rights: DomainRight[], authId: number, dataId: number | undefined): boolean => {
    const r = rights.find((x) => x.authId === authId);
    if (!r) return false;
    return dataId === undefined || (r.dataId !== null && (r.dataId.includes(-1) || r.dataId.includes(dataId)));
};

/** Compares one table holder's rights (of one role or the API user) with its units. */
function unitFindings(holder: TableHolder, units: Unit[], rights: DomainRight[] | Unknown, roleId?: number): RightsFinding[] {
    return units.map((u) => {
        const kind: RightsFinding['kind'] =
            rights === 'unknown' || u.authId === undefined || u.dataId === null ? 'unknown' : holds(rights, u.authId, u.dataId) ? 'ok' : 'missing';
        return { kind, holder, ...(roleId === undefined ? {} : { roleId }), right: u.right, ...(u.category ? { category: u.category } : {}) };
    });
}

function groupFindings(holder: 'admins' | 'guestManagers', group: GroupInput, ids: RightIds): RightsFinding[] {
    if (group.state === 'missing') return [{ kind: 'group-missing', holder, right: '' }];
    const units = unitsOf(holder, ids);
    if (group.roles === 'unknown') return unitFindings(holder, units, 'unknown');
    // A group without roles can't hold any right.
    if (group.roles.length === 0) return unitFindings(holder, units, []);
    return group.roles.flatMap((role) => unitFindings(holder, units, role.rights, role.roleId));
}

function apiUserFindings(input: RightsInput): RightsFinding[] {
    const units = unitsOf('apiUser', input.ids);
    // No API user in `access` yet (the wizard's step 5 sets it): its rows are missing, repair can't grant them.
    if (input.apiUser === null) return units.map((u) => ({ kind: 'missing', holder: 'apiUser', right: u.right, ...(u.category ? { category: u.category } : {}) }));
    return unitFindings('apiUser', units, input.apiUser.rights);
}

/** Whether the table gives `key` on `category` to the holder this domain is. */
function entitled(input: RightsInput, domain: { domainType: string; domainId: number; groupId?: number }, key: string, category: CategoryName): boolean {
    const grants = (holder: TableHolder) => rowsFor(holder).some((r) => r.module === MODULE && r.key === key && Array.isArray(r.on) && r.on.includes(category));
    if (domain.domainType === 'group_role') {
        const groupId = domain.groupId ?? tableGroupOfRole(input, domain.domainId);
        return (groupId === input.groups.admins.groupId && grants('admins')) || (groupId === input.groups.guestManagers.groupId && grants('guestManagers'));
    }
    return domain.domainType === 'person' && domain.domainId === input.apiUser?.personId && grants('apiUser');
}

function tableGroupOfRole(input: RightsInput, roleId: number): number | undefined {
    for (const g of [input.groups.admins, input.groups.guestManagers]) if (g.roles !== 'unknown' && g.roles.some((r) => r.roleId === roleId)) return g.groupId;
    return undefined;
}

interface Domain {
    domainType: PermissionDomain;
    domainId: number;
    groupId?: number;
    rights: DomainRight[] | Unknown | undefined;
}
const domainKey = (domainType: string, domainId: number) => `${domainType}:${domainId}`;

/** The domains whose direct rights are known: the table's roles, the API user, and those `loadRightsInput` read. */
function knownDomains(input: RightsInput): Map<string, Domain> {
    const out = new Map<string, Domain>();
    for (const g of [input.groups.admins, input.groups.guestManagers]) {
        if (g.state === 'missing' || g.roles === 'unknown') continue;
        for (const r of g.roles) out.set(domainKey('group_role', r.roleId), { domainType: 'group_role', domainId: r.roleId, groupId: g.groupId, rights: r.rights });
    }
    if (input.apiUser) out.set(domainKey('person', input.apiUser.personId), { domainType: 'person', domainId: input.apiUser.personId, rights: input.apiUser.rights });
    for (const d of input.domains) if (!out.has(domainKey(d.domainType, d.domainId))) out.set(domainKey(d.domainType, d.domainId), { ...d });
    return out;
}

function holderOf(input: RightsInput, d: Domain): OtherHolder {
    const n = input.names;
    if (d.domainType === 'person') return { personId: d.domainId, name: n.persons[d.domainId] ?? `#${d.domainId}` };
    if (d.domainType === 'status') return { statusId: d.domainId, name: n.statuses[d.domainId] ?? `#${d.domainId}` };
    const groupId = d.groupId ?? tableGroupOfRole(input, d.domainId);
    const group = groupId === undefined ? '' : (n.groups[groupId] ?? `#${groupId}`);
    const role = n.roles[d.domainId];
    const name = role ? (group ? `${group} (${role})` : role) : group || `#${d.domainId}`;
    return { ...(groupId === undefined ? {} : { groupId }), roleId: d.domainId, name };
}

/**
 * The delete that removes the one ID giving `key` on `category` to this domain, or `undefined` when there is none to
 * offer. A revoke is always a single ID (ruling R8: ChurchTools removing exactly the given IDs of a larger selection
 * is measured only for one ID). None is offered when the domain's rights couldn't be read, when the right comes both
 * through the category and through "all categories" (`-1`; one ID alone wouldn't take it away), or when it comes
 * through `-1` on a domain the table gives the same right on another category (revoking `-1` would take that away).
 */
function revokeOf(input: RightsInput, d: Domain, key: string, authId: number, categoryId: number): PermissionChange | undefined {
    if (d.rights === undefined || d.rights === 'unknown') return undefined;
    const selection = d.rights.find((r) => r.authId === authId)?.dataId;
    if (!selection) return undefined;
    const explicit = selection.includes(categoryId);
    const all = selection.includes(-1);
    if (explicit && all) return undefined;
    if (all && CATEGORY_NAMES.some((c) => entitled(input, d, key, c))) return undefined;
    if (!explicit && !all) return undefined;
    return { domainType: d.domainType, domainId: d.domainId, operation: 'delete', authId, dataId: [explicit ? categoryId : -1] };
}

/** Rights outside the table (spec 8.6): who holds a checked right through a domain the table doesn't give it to. */
function extraFindings(input: RightsInput): RightsFinding[] {
    const domains = knownDomains(input);
    const operators = new Set(input.operatorIds);
    const out: RightsFinding[] = [];
    for (const { key, category } of EXTRA_RIGHTS) {
        const right = `${MODULE}:${key}`;
        const authId = input.ids.catalog.get(right);
        const list = input.holderLists.find((l) => l.right === right && l.category === category);
        const categoryId = input.ids.categories[category] as number | undefined;
        if (authId === undefined || categoryId === undefined || !list || list.holders === 'unknown') {
            out.push({ kind: 'unknown', holder: { name: '' }, right, category });
            if (authId === undefined || categoryId === undefined) continue;
        }
        // Persons per domain they hold the right through, and persons through an origin we can't change here.
        const via = new Map<string, { domain: Domain; persons: Set<number> }>();
        const otherPersons = new Set<number>();
        if (list && list.holders !== 'unknown') {
            for (const h of list.holders) {
                for (const s of h.sources ?? [{ domainType: 'other' as const, originType: 'unknown' }]) {
                    if (s.domainType === 'other') {
                        // Measured: the `superAdmin` origin alone gives none of the module's rights.
                        if (s.originType !== 'superAdmin') otherPersons.add(h.personId);
                        continue;
                    }
                    const k = domainKey(s.domainType, s.domainId);
                    const known = domains.get(k);
                    const groupId = s.domainType === 'group_role' ? s.groupId : undefined;
                    const domain: Domain = !known
                        ? { domainType: s.domainType, domainId: s.domainId, rights: undefined, ...(groupId === undefined ? {} : { groupId }) }
                        : known.groupId === undefined && groupId !== undefined
                          ? { ...known, groupId }
                          : known;
                    const entry = via.get(k) ?? { domain, persons: new Set<number>() };
                    entry.persons.add(h.personId);
                    via.set(k, entry);
                }
            }
        }
        const candidates = new Map<string, Domain>([...domains, ...[...via].map(([k, v]) => [k, v.domain] as const)]);
        for (const [k, d] of candidates) {
            const direct = d.rights !== undefined && d.rights !== 'unknown' && holds(d.rights, authId, categoryId);
            if (!direct && !via.has(k)) continue;
            // A role whose group isn't known could be a table group's own: never call it extra, never offer a revoke.
            if (d.domainType === 'group_role' && (d.groupId ?? tableGroupOfRole(input, d.domainId)) === undefined) {
                out.push({ kind: 'unknown', holder: holderOf(input, d), right, category });
                continue;
            }
            if (entitled(input, d, key, category)) continue;
            // The operator's own rights (O1) aren't reported: neither their person grant nor a role only they hold,
            // except on the table's groups: whoever joins those later would get the right too.
            if (d.domainType === 'person' && operators.has(d.domainId)) continue;
            const persons = via.get(k)?.persons;
            const tableGroup = [input.groups.admins.groupId, input.groups.guestManagers.groupId].includes(d.groupId ?? -1);
            if (!tableGroup && persons && persons.size > 0 && [...persons].every((p) => operators.has(p))) continue;
            const revoke = revokeOf(input, d, key, authId, categoryId);
            // A revoke of "all categories" (-1) is one finding for all of them (no category): one button, one change.
            if (revoke?.dataId?.[0] === -1) {
                const same = (f: RightsFinding) => f.revoke !== undefined && JSON.stringify(f.revoke) === JSON.stringify(revoke);
                if (!out.some(same)) out.push({ kind: 'extra', holder: holderOf(input, d), right, revoke });
                continue;
            }
            out.push({ kind: 'extra', holder: holderOf(input, d), right, category, ...(revoke ? { revoke } : {}) });
        }
        for (const personId of otherPersons) {
            if (operators.has(personId)) continue;
            // Through a group type role or another origin: listed, but it can't be revoked from here.
            out.push({ kind: 'extra', holder: { personId, name: input.names.persons[personId] ?? `#${personId}` }, right, category });
        }
    }
    return out;
}

export function checkRights(input: RightsInput): RightsFinding[] {
    return [
        ...groupFindings('admins', input.groups.admins, input.ids),
        ...groupFindings('guestManagers', input.groups.guestManagers, input.ids),
        ...apiUserFindings(input),
        ...extraFindings(input),
    ];
}

/** Runs a read; anything but an expired session becomes `fallback`. */
async function orElse<T, F>(load: () => Promise<T>, fallback: (error: unknown) => F): Promise<T | F> {
    try {
        return await load();
    } catch (error) {
        if (error instanceof NotAuthenticatedError) throw error;
        return fallback(error);
    }
}
const gone = (error: unknown) => error instanceof CtHttpError && error.status === 404;
const unknown = (): Unknown => 'unknown';

async function loadGroup(ct: CtApi, groupId: number, names: RightsInput['names']): Promise<GroupInput> {
    const details = await orElse(() => ct.groupDetails(groupId), (e) => (gone(e) ? ('missing' as const) : unknown()));
    if (details === 'missing') return { groupId, state: 'missing', roles: [] };
    if (details !== 'unknown') names.groups[groupId] = details.name;
    const roles = await orElse(async () => {
        const list = await ct.groupRoles(groupId);
        return Promise.all(
            list.map(async (role): Promise<RoleInput> => {
                if (role.name) names.roles[role.id] = role.name;
                return { roleId: role.id, rights: await orElse(() => ct.domainPermissions('group_role', role.id), unknown) };
            }),
        );
    }, unknown);
    return { groupId, state: details === 'unknown' ? 'unknown' : 'present', roles };
}

/** Operators: the `superAdmin` origin plus `view` and `create custom category` from an own grant (as `isOperator`). */
async function loadOperators(ct: CtApi, ids: RightIds): Promise<number[]> {
    const authId = (key: string) => {
        const id = ids.catalog.get(`${MODULE}:${key}`);
        if (id === undefined) throw new Error(`The rights catalog has no ${MODULE}:${key}`);
        return id;
    };
    const own = (h: Holder) => h.originTypes.some((t) => t !== 'superAdmin');
    const view = await ct.permissionHolders(authId('view'));
    const create = await ct.permissionHolders(authId('create custom category'));
    return create.filter((h) => own(h) && h.originTypes.includes('superAdmin') && view.some((v) => v.personId === h.personId && own(v))).map((h) => h.personId);
}

/**
 * Reads everything `checkRights` needs. Each part that can't be read is `unknown` (a deleted group is `missing`), so
 * the check says it couldn't verify it. Needs `administer persons` (the operator); with less, everything is unknown.
 */
export async function loadRightsInput(ct: CtApi, ids: RightIds, access: Access): Promise<RightsInput> {
    const names: RightsInput['names'] = { persons: {}, groups: {}, roles: {}, statuses: {} };
    const admins = await loadGroup(ct, access.groups.admins.groupId, names);
    const guestManagers = await loadGroup(ct, access.groups.guestManagers.groupId, names);
    const apiUser: ApiUserInput | null = access.apiUser
        ? { personId: access.apiUser.personId, rights: await orElse(() => ct.domainPermissions('person', access.apiUser!.personId), unknown) }
        : null;
    const operatorIds = await orElse(() => loadOperators(ct, ids), (): number[] => []);
    const holderLists = await Promise.all(
        EXTRA_RIGHTS.map(async ({ key, category }): Promise<HolderList> => {
            const right = `${MODULE}:${key}`;
            const authId = ids.catalog.get(right);
            const categoryId = ids.categories[category] as number | undefined;
            // Without the category's ID, never ask for holders without one (that would list a different right).
            const holders = authId === undefined || categoryId === undefined ? unknown() : await orElse(() => ct.permissionHolders(authId, categoryId), unknown);
            return { right, category, holders };
        }),
    );

    // The domains outside the table someone holds a checked right through: their rights give the exact selection.
    const known = new Set<string>();
    for (const g of [admins, guestManagers]) if (g.roles !== 'unknown') for (const r of g.roles) known.add(domainKey('group_role', r.roleId));
    if (apiUser) known.add(domainKey('person', apiUser.personId));
    const sources = new Map<string, { domainType: PermissionDomain; domainId: number; groupId?: number }>();
    const persons = new Set<number>(apiUser ? [apiUser.personId] : []);
    for (const list of holderLists) {
        if (list.holders === 'unknown') continue;
        for (const h of list.holders) {
            // Names are needed only where a person is the holder shown: their own grant, or an origin we can't change.
            if (!h.sources || h.sources.some((s) => s.domainType === 'other' && s.originType !== 'superAdmin')) persons.add(h.personId);
            for (const s of h.sources ?? []) {
                if (s.domainType === 'other') continue;
                if (s.domainType === 'person') persons.add(s.domainId);
                sources.set(domainKey(s.domainType, s.domainId), { domainType: s.domainType, domainId: s.domainId, ...(s.domainType === 'group_role' ? { groupId: s.groupId } : {}) });
            }
        }
    }
    const domains: DomainInput[] = [];
    for (const [k, s] of sources) {
        if (known.has(k)) continue;
        domains.push({ domainType: s.domainType, domainId: s.domainId, ...(s.groupId === undefined ? {} : { groupId: s.groupId }), rights: await orElse(() => ct.domainPermissions(s.domainType, s.domainId), unknown) });
    }

    // Names, for display only: a failed read leaves the ID as the name.
    for (const personId of persons) {
        const login = await orElse(() => ct.personLogin(personId), () => null);
        const name = login ? `${login.firstName} ${login.lastName}`.trim() : '';
        if (name) names.persons[personId] = name;
    }
    const groupIds = new Set([...sources.values()].flatMap((s) => (s.groupId === undefined || s.groupId in names.groups ? [] : [s.groupId])));
    for (const groupId of groupIds) {
        const details = await orElse(() => ct.groupDetails(groupId), () => null);
        if (details) names.groups[groupId] = details.name;
        const roles = await orElse(() => ct.groupRoles(groupId), () => []);
        for (const r of roles) if (r.name) names.roles[r.id] = r.name;
    }
    if ([...sources.values()].some((s) => s.domainType === 'status')) {
        const masterdata = await orElse(() => ct.personMasterdata(), () => null);
        for (const s of masterdata?.statuses ?? []) names.statuses[s.id] = s.name;
    }

    return { ids, groups: { admins, guestManagers }, apiUser, operatorIds, holderLists, domains, names };
}
