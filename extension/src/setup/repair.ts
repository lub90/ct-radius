import type { CtApi, PermissionChange } from 'ct-utils';
import type { Access } from '@/model/schemas';
import type { RightsFinding } from './check-rights';
import { authIdOf, rightKey, rowsFor, type RightIds } from './rights';

/**
 * "Reparieren" and "Recht entziehen" (spec 8.6). Repair only grants (`save`) the table's rights that the check found
 * missing; nothing is ever revoked automatically. `revokeOne` removes one extra right, and only on an explicit click.
 */

/**
 * The `save` changes that grant the `missing` findings, one per (domain, right) with the data IDs merged. Only rows of
 * the table are granted; findings it can't place (unknown, no API user yet, a group without roles) are skipped.
 */
export function repairChanges(findings: RightsFinding[], ids: RightIds, access: Access): PermissionChange[] {
    const merged = new Map<string, PermissionChange>();
    for (const f of findings) {
        if (f.kind !== 'missing' || typeof f.holder !== 'string') continue;
        const holder = f.holder;
        const row = rowsFor(holder).find((r) => rightKey(r) === f.right && (f.category === undefined ? !Array.isArray(r.on) : Array.isArray(r.on) && r.on.includes(f.category)));
        if (!row) continue;
        let domain: Pick<PermissionChange, 'domainType' | 'domainId'>;
        if (holder === 'apiUser') {
            if (!access.apiUser) continue;
            domain = { domainType: 'person', domainId: access.apiUser.personId };
        } else {
            if (f.roleId === undefined) continue;
            domain = { domainType: 'group_role', domainId: f.roleId };
        }
        let dataId: number[] | undefined;
        if (f.category !== undefined) dataId = [ids.categories[f.category]];
        else if (row.on === 'managersGroup') {
            if (ids.managersGroupId === undefined) continue;
            dataId = [ids.managersGroupId];
        }
        const authId = authIdOf(row, ids.catalog);
        const key = `${domain.domainType}:${domain.domainId}:${authId}`;
        const before = merged.get(key);
        const data = dataId === undefined ? before?.dataId : [...new Set([...(before?.dataId ?? []), ...dataId])];
        merged.set(key, { ...domain, operation: 'save', authId, ...(data === undefined ? {} : { dataId: data }) });
    }
    return [...merged.values()];
}

/**
 * Revokes the one extra right of a finding: its `revoke`, a `delete` of exactly that selection. Throws before any
 * request for anything else (a `delete` without `dataId` would remove the whole right).
 */
export async function revokeOne(ct: CtApi, f: RightsFinding): Promise<void> {
    const r = f.revoke;
    if (f.kind !== 'extra' || !r) throw new Error('Only an extra right with a revoke can be revoked');
    if (r.operation !== 'delete' || !Array.isArray(r.dataId) || r.dataId.length === 0) throw new Error('A revoke must delete an exact selection');
    await ct.applyPermissions([r]);
}
