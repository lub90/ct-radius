import type { Permissions } from 'ct-utils';

/**
 * The role in the UI (spec section 5), derived from the person's ChurchTools rights on the module, not from group
 * membership: `edit custom data` on settings is admin, else `create custom data` on guests is manager.
 */
export type Role = 'admin' | 'manager' | 'none';

export function roleOf(p: Permissions, ids: { settings: number; guests: number }): Role {
    if (p.view !== true) return 'none';
    if (p['edit custom data'].includes(ids.settings)) return 'admin';
    if (p['create custom data'].includes(ids.guests)) return 'manager';
    return 'none';
}
