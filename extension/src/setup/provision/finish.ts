import type { CtApi, PermissionChange } from 'ct-utils';
import type { Access, Settings } from '@/model/schemas';
import type { RadiusStore } from '@/store/repository';
import { checkRights, loadRightsInput, type RightsFinding } from '../check-rights';
import { sameAccess } from '../grants';
import { AccessChangedError } from '../group-change';
import { changesFor, type RightIds } from '../rights';
import { ConflictError } from '@/store/repository';
import type { SettingsDraft } from '../session';
import { categoryIds } from './categories';
import { GroupWithoutRolesError } from './groups';
import { withRightsRetry } from './retry';

export type { SettingsDraft, SettingsInput } from '../session';

/** The table's rights didn't read back after granting them (or a group is gone): `settings` was not written. */
export class RightsMissingError extends Error {
    readonly findings: RightsFinding[];
    constructor(findings: RightsFinding[]) {
        super('Rights of the table are missing after granting them');
        this.name = 'RightsMissingError';
        this.findings = findings;
    }
}

/** The bulk API takes at most 100 changes per call. */
const BULK = 100;

/** Findings that stop the setup: a table right still missing, or a group gone. Extra and unknown ones are reported. */
export const blocking = (findings: RightsFinding[]): RightsFinding[] => findings.filter((f) => f.kind === 'missing' || f.kind === 'group-missing');

/** One change per (domain, right), with the data IDs merged (the same group in two roles must not send a right twice). */
function merge(changes: PermissionChange[]): PermissionChange[] {
    const out = new Map<string, PermissionChange>();
    for (const c of changes) {
        const key = `${c.domainType}:${c.domainId}:${c.authId}`;
        const before = out.get(key);
        const dataId = before?.dataId === undefined && c.dataId === undefined ? undefined : [...new Set([...(before?.dataId ?? []), ...(c.dataId ?? [])])];
        out.set(key, { ...c, ...(dataId === undefined ? {} : { dataId }) });
    }
    return [...out.values()];
}

/**
 * Step 7 „Fertig“ (spec 8.5): grants every row of the rights table to the two groups and the API user (`save` only:
 * nothing is ever revoked), runs the rights check (repeated while ChurchTools' rights cache catches up), then writes
 * `settings` with `schema` **last**, so the installation counts as set up only when everything before is in place. It
 * saves with the base step 6 loaded (`draft.expected`): `null` overwrites the legacy or invalid value in place, a
 * revision must still be the stored one. A value changed since step 6 is `ConflictError`, checked before any grant and
 * again by the save itself; nothing is overwritten.
 * `confirmed`: the `access` whose recipients were confirmed. Stored groups, API user or revision that differ from it are
 * `AccessChangedError` before anything is granted; the grants go to the confirmed ones.
 * Guests are neither read nor written. Repeating it is harmless (`save` adds what is there already).
 */
export async function finishSetup(
    ct: CtApi,
    store: Pick<RadiusStore, 'readAccess' | 'readSettings' | 'saveSettings'>,
    moduleId: number,
    draft: SettingsDraft,
    confirmed: Access,
): Promise<{ findings: RightsFinding[]; settings: Settings }> {
    const read = await store.readAccess();
    if (read.state !== 'ok') throw new Error(`access is not stored (${read.state})`);
    if (!sameAccess(read.value, confirmed)) throw new AccessChangedError();
    const access = confirmed;
    if (!access.apiUser) throw new Error('access names no API user yet');
    const before = await store.readSettings();
    if (before.state === 'newer' || before.state === 'duplicates') throw new Error(`settings cannot be saved: ${before.state}`);
    const stored = before.state === 'ok' ? before.value.revision : null;
    if (stored !== draft.expected) throw new ConflictError('settings changed since step 6');

    const ids: RightIds = { catalog: await ct.permissionDefinitions(), categories: await categoryIds(ct, moduleId), managersGroupId: access.groups.guestManagers.groupId };
    const roles = async (groupId: number): Promise<number[]> => {
        const list = (await withRightsRetry(() => ct.groupRoles(groupId))).map((r) => r.id);
        if (list.length === 0) throw new GroupWithoutRolesError(groupId);
        return list;
    };
    const changes = merge([
        ...changesFor('admins', { kind: 'group', roleIds: await roles(access.groups.admins.groupId) }, ids),
        ...changesFor('guestManagers', { kind: 'group', roleIds: await roles(access.groups.guestManagers.groupId) }, ids),
        ...changesFor('apiUser', { kind: 'person', personId: access.apiUser.personId }, ids),
    ]);
    if (changes.some((c) => c.operation !== 'save')) throw new Error('The setup only grants');
    for (let i = 0; i < changes.length; i += BULK) await ct.applyPermissions(changes.slice(i, i + BULK));

    const findings = await withRightsRetry(
        async () => {
            const found = checkRights(await loadRightsInput(ct, ids, access));
            if (blocking(found).length > 0) throw new RightsMissingError(found);
            return found;
        },
        undefined,
        (error) => error instanceof RightsMissingError,
    );

    const saved = await store.saveSettings(draft.values, draft.expected);
    return { findings, settings: saved };
}
