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

/** The ID to revoke was no longer selected when read right before: someone changed it meanwhile; nothing was sent. */
export class AlreadyChangedError extends Error {
    readonly id: number;
    constructor(id: number) {
        super(`The right was already changed in ChurchTools: ID ${id} is no longer selected; check again`);
        this.name = 'AlreadyChangedError';
        this.id = id;
    }
}

/** The revoke was sent, but the selection couldn't be read back afterwards (unknown whether more vanished). */
export class RevokeUnverifiedError extends Error {
    constructor(cause: unknown) {
        super('The right was revoked, but the remaining selection couldn’t be read back; check again', { cause });
        this.name = 'RevokeUnverifiedError';
    }
}

/**
 * ChurchTools removed more than the one ID: `ids` vanished with it. `restored`: they were granted back at once;
 * otherwise granting them back failed (`cause`) and they must be granted again by hand.
 */
export class RevokedMoreError extends Error {
    readonly id: number;
    readonly ids: number[];
    readonly restored: boolean;
    constructor(id: number, ids: number[], restored: boolean, cause?: unknown) {
        super(
            restored
                ? `ChurchTools removed more than the revoked ID ${id}: IDs ${ids.join(', ')} vanished and were granted back`
                : `ChurchTools removed more than the revoked ID ${id}: IDs ${ids.join(', ')} vanished and could NOT be granted back; grant them again by hand`,
            cause === undefined ? undefined : { cause },
        );
        this.name = 'RevokedMoreError';
        this.id = id;
        this.ids = ids;
        this.restored = restored;
    }
}

/**
 * The one safe way to take a selected ID away (ruling R8/R11): one `delete` of exactly one ID, in a call of its own.
 * Reads the domain's selection right before (the ID gone: `AlreadyChangedError`, nothing sent) and after; any other ID
 * that vanished with it is granted back at once (`save`) and reported (`RevokedMoreError`, `restored` says whether
 * that worked). A selection that can't be read back afterwards is `RevokeUnverifiedError`.
 *
 * `retryDelete` wraps the `delete` call alone (e.g. `withRightsRetry`): retrying the whole function would read the
 * ID as gone after a `delete` that was applied but answered with an error, and skip the read-back.
 */
export async function safeRevoke(
    ct: CtApi,
    domain: Pick<PermissionChange, 'domainType' | 'domainId'>,
    authId: number,
    id: number,
    retryDelete: (call: () => Promise<void>) => Promise<void> = (call) => call(),
): Promise<void> {
    const { domainType, domainId } = domain;
    const selection = async () => (await ct.domainPermissions(domainType, domainId)).find((x) => x.authId === authId)?.dataId ?? [];
    const before = await selection();
    if (!before.includes(id)) throw new AlreadyChangedError(id);
    await retryDelete(() => ct.applyPermissions([{ domainType, domainId, operation: 'delete', authId, dataId: [id] }]));
    let after: number[];
    try {
        after = await selection();
    } catch (error) {
        throw new RevokeUnverifiedError(error);
    }
    const vanished = before.filter((x) => x !== id && !after.includes(x));
    if (vanished.length === 0) return;
    // This may also re-grant an ID someone removed concurrently: intended, the rule is never to remove more than asked.
    try {
        await ct.applyPermissions([{ domainType, domainId, operation: 'save', authId, dataId: vanished }]);
    } catch (error) {
        throw new RevokedMoreError(id, vanished, false, error);
    }
    throw new RevokedMoreError(id, vanished, true);
}

/**
 * Revokes the one extra right of a finding: its `revoke`, a `delete` of exactly one ID, through `safeRevoke`. Throws
 * before any request for anything else (a `delete` without `dataId` would remove the whole right).
 */
export async function revokeOne(ct: CtApi, f: RightsFinding): Promise<void> {
    const r = f.revoke;
    if (f.kind !== 'extra' || !r) throw new Error('Only an extra right with a revoke can be revoked');
    if (r.operation !== 'delete' || !Array.isArray(r.dataId) || r.dataId.length !== 1) throw new Error('A revoke must delete exactly one selected ID');
    await safeRevoke(ct, r, r.authId, r.dataId[0]!);
}
