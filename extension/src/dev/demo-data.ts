/**
 * Invented demo data for `npm run dev`: no real people, no real instance. The guests match the page mockups
 * (`gast-k7m2p`, `gast-q3x9a`, `gast-semester`, `gast-beamer-saal`, one expired); their dates are relative to `now`
 * so that the pills always look right. Plain data and pure functions, nothing runs at the top level.
 */
import type { CtApi, CtValue, Permissions } from 'ct-utils';
import type { FakeCtSeed } from 'ct-utils/fake';

export type DemoRole = 'admin' | 'manager' | 'operator' | 'operator-setup';
export const DEMO_ROLES: readonly DemoRole[] = ['admin', 'manager', 'operator', 'operator-setup'];

export const DEMO_CT_URL = 'https://gemeinde.demo.invalid';

const MODULE_ID = 7;
const ME = 1;
const API_USER = 2;
const ADMINS = 10;
const MANAGERS = 11;
const ADMIN_ROLE = 100;
const MANAGER_ROLE = 110;
const CATEGORY = { settings: 1, access: 2, guests: 3 } as const;

const NO_RIGHTS: Permissions = {
    view: false, 'create custom category': false, 'view custom category': [], 'edit custom category': [],
    'delete custom category': [], 'view custom data': [], 'create custom data': [], 'edit custom data': [], 'delete custom data': [],
};

const SETTINGS = {
    allowedVlans: [{ id: 30, name: 'Gäste' }, { id: 40, name: 'Technik' }],
    defaultVlan: 30,
    vlanRequired: false,
    passwordLength: 10,
    usernameLength: 5,
    usernamePrefix: 'gast-',
    guestSSID: 'Gemeinde-WLAN',
    specialChars: '!?',
};

/** Rights somebody granted by hand to the admins' group before the setup (the wizard offers the group). */
const HAND_GRANTS: NonNullable<FakeCtSeed['grants']> = [
    { domainType: 'group_role', domainId: ADMIN_ROLE, right: 'view' },
    ...['view custom category', 'view custom data', 'edit custom data'].map((right) => ({ domainType: 'group_role' as const, domainId: ADMIN_ROLE, right, ids: [1, 3] })),
];

/**
 * The rights of an installation the wizard has set up, as the rights table gives them (spec section 5), so that the
 * demo admin's rights check finds nothing to repair. Role IDs: `ADMIN_ROLE`, `MANAGER_ROLE`.
 */
function wizardGrants(): NonNullable<FakeCtSeed['grants']> {
    const group = (domainId: number, rights: Record<string, number[]>) => [
        { domainType: 'group_role' as const, domainId, right: 'view' },
        ...Object.entries(rights).map(([right, ids]) => ({ domainType: 'group_role' as const, domainId, right, ids })),
    ];
    const data = (rights: string[], ids: number[]) => Object.fromEntries(rights.map((r) => [r, ids]));
    const write = ['create custom data', 'edit custom data', 'delete custom data'];
    const view = ['view custom category', 'view custom data'];
    return [
        ...group(ADMIN_ROLE, { ...data(view, [1, 2, 3]), ...data(['create custom data', 'delete custom data'], [3]), 'edit custom data': [1, 2, 3] }),
        ...group(MANAGER_ROLE, { ...data(view, [1, 3]), ...data(write, [3]) }),
        { domainType: 'person', domainId: API_USER, right: 'view' },
        ...Object.entries(data(view, [1, 3])).map(([right, ids]) => ({ domainType: 'person' as const, domainId: API_USER, right, ids })),
        // The operator (O1), granted by the wizard to the administrator who ran it.
        ...Object.entries(data([...view, ...write], [1, 2, 3])).map(([right, ids]) => ({ domainType: 'person' as const, domainId: ME, right, ids })),
    ];
}

const DAY = 24 * 60 * 60 * 1000;

/** A time `days` from `now` at `hour:minute` local time. */
function at(now: Date, days: number, hour: number, minute = 0): string {
    const d = new Date(now.getTime() + days * DAY);
    d.setHours(hour, minute, 0, 0);
    return d.toISOString();
}

/** The demo guests as stored JSON strings. */
export function demoGuests(now: Date): string[] {
    const guest = (username: string, password: string, from: string, to: string | null, extra: object = {}) =>
        JSON.stringify({ username, password, valid: { from, to }, ...extra });
    const year = now.getFullYear();
    const semesterEnd = new Date(year, 2, 31, 23, 59);
    if (semesterEnd <= now) semesterEnd.setFullYear(year + 1);
    return [
        guest('gast-k7m2p', 'aB3?cD4eF5', at(now, -3, 9), at(now, 2, 22), { assignedVlan: 30 }),
        guest('gast-semester', 'Mn8!kLp2Qw', at(now, -60, 8), semesterEnd.toISOString(), { assignedVlan: 30, comment: 'Gastdozent Semester' }),
        guest('gast-q3x9a', 'pW9!zz4Rtv', at(now, 29, 9), at(now, 45, 17), { assignedVlan: 30, comment: 'Freizeitgruppe' }),
        guest('gast-z1b4c', 'Xy7!pQ2mZr', at(now, -20, 9), at(now, -12, 18)),
        guest('gast-beamer-saal', 'Qq5?vB8nHd', '2025-03-01T08:00:00.000Z', null, { assignedVlan: 40, comment: 'Beamer großer Saal' }),
    ];
}

export function demoSettings(): Record<string, unknown> {
    return { ...SETTINGS, schema: 1, revision: 1, slip: { subline: 'Evangelische Gemeinde Musterstadt', infoText: 'Bitte nutze das WLAN nur für Gemeindezwecke.' } };
}

const demoAccess = () => ({ schema: 1, revision: 1, groups: { admins: { groupId: ADMINS }, guestManagers: { groupId: MANAGERS } }, apiUser: { personId: API_USER } });

/** The fake ChurchTools seed for a role. */
export function demoSeed(role: DemoRole, now: Date): FakeCtSeed {
    const setup = role === 'operator-setup';
    const stored = (id: number, category: number, value: string): CtValue => ({ id, dataCategoryId: category, value });
    const guests = demoGuests(now).map((value, i) => stored(10 + i, CATEGORY.guests, value));
    const values: CtValue[] = setup
        // Today's installation: old settings (no schema), guests, no `access`.
        ? [stored(1, CATEGORY.settings, JSON.stringify(SETTINGS)), ...guests]
        : [stored(1, CATEGORY.settings, JSON.stringify(demoSettings())), stored(2, CATEGORY.access, JSON.stringify(demoAccess())), ...guests];
    const categories = [
        { id: CATEGORY.settings, name: 'settings', shorty: 'settings' },
        { id: CATEGORY.guests, name: 'guests', shorty: 'guests' },
        ...(setup ? [] : [{ id: CATEGORY.access, name: 'access', shorty: 'access' }]),
    ];
    const all = [CATEGORY.settings, CATEGORY.access, CATEGORY.guests];
    const permissions: Permissions =
        role === 'manager'
            ? { ...NO_RIGHTS, view: true, 'view custom category': [1, 3], 'view custom data': [1, 3], 'create custom data': [3], 'edit custom data': [3], 'delete custom data': [3] }
            : role === 'admin'
              ? { ...NO_RIGHTS, view: true, 'view custom category': all, 'view custom data': all, 'create custom data': [3], 'edit custom data': all, 'delete custom data': [3] }
              : role === 'operator'
              ? { ...NO_RIGHTS, view: true, 'create custom category': true, 'view custom category': all, 'view custom data': all, 'create custom data': all, 'edit custom data': all, 'delete custom data': all }
              : { ...NO_RIGHTS, view: true, 'create custom category': true };
    return {
        moduleKey: 'ctradius',
        moduleId: MODULE_ID,
        currentPersonId: ME,
        persons: [
            { id: ME, firstName: role === 'manager' ? 'Mara' : 'Ada', lastName: role === 'manager' ? 'Muster' : 'Admin' },
            { id: API_USER, firstName: 'Radius', lastName: 'Server' },
            { id: 3, firstName: 'Tina', lastName: 'Technik' },
        ],
        // Before the setup only the admins' group exists (rights granted by hand); the wizard creates the managers'.
        groups: [
            { id: ADMINS, name: 'WLAN-Admins', memberIds: role === 'admin' || role === 'operator' ? [ME] : [3] },
            ...(setup ? [] : [{ id: MANAGERS, name: 'WLAN-Verwalter', memberIds: role === 'manager' ? [ME] : [] }]),
        ],
        groupRoles: [{ id: ADMIN_ROLE, groupId: ADMINS, isDefault: true }, { id: MANAGER_ROLE, groupId: MANAGERS, isDefault: true }],
        categories,
        values,
        permissions,
        viewAllGroups: setup,
        viewGroupIds: [ADMINS, MANAGERS],
        // The demo operator is a super admin who ran the wizard; the plain admin is not: the rights check and the API user's
        // name work. The manager sees only what a manager sees.
        ...(setup ? { superAdminIds: [ME], grants: HAND_GRANTS } : role === 'operator' ? { superAdminIds: [ME], grants: wizardGrants() } : {}),
    };
}

/**
 * The one right of the admin setup the fake's seed can't hold: `churchgroup:view group` on the managers group (table
 * row A4), granted to the admins' role. Only for the demo operator; started right away, ahead of the app's first request.
 */
export async function grantDemoGroupView(ct: CtApi): Promise<void> {
    const authId = (await ct.permissionDefinitions()).get('churchgroup:view group');
    if (authId === undefined) return;
    await ct.applyPermissions([{ domainType: 'group_role', domainId: ADMIN_ROLE, operation: 'save', authId, dataId: [MANAGERS] }]);
}
