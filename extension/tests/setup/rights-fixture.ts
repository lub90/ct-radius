// Adapted from ct-pass-store extension/src/setup/check-rights.test.ts (its fake instance)
import { type CtApi, type PermissionChange, type Permissions } from 'ct-utils';
import { createFakeChurchTools } from 'ct-utils/fake';
import { SCHEMA_VERSION, type Access } from '@/model/schemas';
import { changesFor, type RightIds } from '@/setup/rights';
import { checkRights, loadRightsInput, type RightsFinding } from '@/setup/check-rights';

const NO_RIGHTS: Permissions = {
    view: false, 'create custom category': false, 'view custom category': [], 'edit custom category': [],
    'delete custom category': [], 'view custom data': [], 'create custom data': [], 'edit custom data': [], 'delete custom data': [],
};
export const OPERATOR = 1;
export const API_USER = 9;
export const ADMINS = 10;
export const MANAGERS = 11;
export const OTHER = 12;
const CATEGORIES = { settings: 1, access: 2, guests: 3 };

/** Operator 1 (super admin with own view + create custom category) and person 2 in admins (roles 100, 101);
 *  person 3 in managers (role 110); person 4 in another group (role 120); API user 9. */
export function instance(over: { groups?: { id: number; name: string; memberIds: number[] }[]; viewAllGroups?: boolean } = {}) {
    return createFakeChurchTools({
        ...(over.viewAllGroups ? { viewAllGroups: true } : {}),
        moduleKey: 'ctradius',
        moduleId: 7,
        currentPersonId: OPERATOR,
        persons: [1, 2, 3, 4, 9].map((id) => ({ id, firstName: `P${id}`, lastName: 'X' })),
        groups: over.groups ?? [
            { id: ADMINS, name: 'WLAN Admins', memberIds: [OPERATOR, 2] },
            { id: MANAGERS, name: 'WLAN-Verwalter', memberIds: [3] },
            { id: OTHER, name: 'Technik', memberIds: [4] },
        ],
        categories: Object.entries(CATEGORIES).map(([name, id]) => ({ id, name, shorty: name })),
        values: [],
        permissions: { ...NO_RIGHTS, view: true, 'create custom category': true },
        groupRoles: [
            { id: 100, groupId: ADMINS, isDefault: true },
            { id: 101, groupId: ADMINS },
            { id: 110, groupId: MANAGERS, isDefault: true },
            { id: 120, groupId: OTHER, isDefault: true, name: 'Leiter' },
        ],
        superAdminIds: [OPERATOR],
    });
}

export const CATALOG = await instance().permissionDefinitions();
export const IDS: RightIds = { catalog: CATALOG, categories: CATEGORIES, managersGroupId: MANAGERS };
export const auth = (key: string) => CATALOG.get(key)!;
export const ACCESS: Access = { schema: SCHEMA_VERSION, revision: 0, groups: { admins: { groupId: ADMINS }, guestManagers: { groupId: MANAGERS } }, apiUser: { personId: API_USER } };
/** `access` before the wizard's step 5: no API user yet. */
export const NO_API_USER: Access = { schema: ACCESS.schema, revision: ACCESS.revision, groups: ACCESS.groups };

export const tableChanges = (access: Access = ACCESS): PermissionChange[] => [
    ...changesFor('admins', { kind: 'group', roleIds: [100, 101] }, IDS),
    ...changesFor('guestManagers', { kind: 'group', roleIds: [110] }, IDS),
    ...(access.apiUser ? changesFor('apiUser', { kind: 'person', personId: access.apiUser.personId }, IDS) : []),
];
export async function granted(ct: CtApi, without?: (c: PermissionChange) => PermissionChange | null) {
    const changes = tableChanges().map((c) => (without ? without(c) : c)).filter((c): c is PermissionChange => c !== null);
    await ct.applyPermissions(changes);
}
export const check = async (ct: CtApi, access: Access = ACCESS) => checkRights(await loadRightsInput(ct, IDS, access));
export const notOk = (f: RightsFinding[]) => f.filter((x) => x.kind !== 'ok');

