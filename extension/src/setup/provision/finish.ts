import type { CtApi, PermissionChange } from 'ct-utils';
import type { Settings } from '@/model/schemas';
import type { RadiusStore } from '@/store/repository';
import { checkRights, loadRightsInput, type RightsFinding } from '../check-rights';
import { changesFor, type RightIds } from '../rights';
import type { SettingsInput } from '../session';
import { categoryIds } from './categories';
import { GroupWithoutRolesError } from './groups';
import { withRightsRetry } from './retry';

export type { SettingsInput } from '../session';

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
 * `settings` with `schema` **last**, so the installation counts as set up only when everything before is in place. A
 * legacy or invalid value is overwritten in place (revision `null`), an `ok` one is saved with its loaded revision.
 * Guests are neither read nor written. Repeating it is harmless (`save` adds what is there already).
 */
export async function finishSetup(
    ct: CtApi,
    store: Pick<RadiusStore, 'readAccess' | 'readSettings' | 'saveSettings'>,
    moduleId: number,
    settings: SettingsInput,
): Promise<{ findings: RightsFinding[]; settings: Settings }> {
    const read = await store.readAccess();
    if (read.state !== 'ok') throw new Error(`access is not stored (${read.state})`);
    const access = read.value;
    if (!access.apiUser) throw new Error('access names no API user yet');
    const before = await store.readSettings();
    if (before.state === 'newer' || before.state === 'duplicates') throw new Error(`settings cannot be saved: ${before.state}`);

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

    const current = await store.readSettings();
    const saved = await store.saveSettings(settings, current.state === 'ok' ? current.value.revision : null);
    return { findings, settings: saved };
}
