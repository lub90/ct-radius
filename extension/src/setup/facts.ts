// Adapted from ct-pass-store extension/src/setup/facts.ts (no backend, key, OAuth or service user)
/**
 * What ChurchTools has now, for the planner (`SetupFacts`): read on every page change, so a reload or a second tab is
 * the normal path. Display and planning only: ChurchTools checks every write.
 */
import { CtForbiddenError, CtHttpError, type CtApi, type Permissions } from 'ct-utils';
import { EXTENSION_KEY } from '@/config';
import type { Access } from '@/model/schemas';
import type { RadiusStore } from '@/store/repository';
import type { SetupFacts } from './plan';
import { apiUserExists } from './provision/api-user';
import { operatorStatus, type OperatorStatus } from './provision/operator';
import { CATEGORY_NAMES, rowsFor, type CategoryName } from './rights';
import type { SetupSession } from './session';

export interface SetupContext {
    moduleId: number;
    me: { id: number; name: string };
}

/** The extension's module isn't in ChurchTools (the extension isn't installed). */
export class ModuleMissingError extends Error {
    constructor() {
        super(`The custom module "${EXTENSION_KEY}" was not found`);
        this.name = 'ModuleMissingError';
    }
}

export async function loadContext(ct: CtApi): Promise<SetupContext> {
    const who = await ct.whoami();
    const moduleId = await ct.moduleId(EXTENSION_KEY);
    if (moduleId === null) throw new ModuleMissingError();
    return { moduleId, me: { id: who.id, name: `${who.firstName} ${who.lastName}`.trim() } };
}

/** The operator check with fresh rights. Without `create custom category` the origins call (admins only) isn't made. */
export async function loadOperator(ct: CtApi, me: number, permissions?: Permissions): Promise<OperatorStatus> {
    const p = permissions ?? (await ct.globalPermissions());
    if (p['create custom category'] !== true) return operatorStatus(p, 'forbidden');
    try {
        return operatorStatus(p, await ct.permissionOrigins(me));
    } catch (error) {
        if (error instanceof CtForbiddenError) return operatorStatus(p, 'forbidden');
        throw error;
    }
}

/** The O1 rights on a category, as the effective rights list them. */
const O1_KEYS = [...new Set(rowsFor('operator').map((row) => row.key as keyof Permissions))];
const holdsO1 = (permissions: Permissions, categoryId: number): boolean =>
    O1_KEYS.every((key) => {
        const ids = permissions[key];
        return Array.isArray(ids) && ids.includes(categoryId);
    });

const gone = (error: unknown): boolean => error instanceof CtHttpError && error.status === 404;

/**
 * A category counts only when it exists **and** the operator holds O1 on it: an earlier run interrupted between
 * creating and granting repeats step 2 (`ensureCategories` reuses what exists). `session` adds its admin group to
 * the groups checked for existence.
 */
export async function loadFacts(ct: CtApi, store: Pick<RadiusStore, 'readAccess' | 'readSettings'>, session?: SetupSession): Promise<SetupFacts> {
    const me = (await ct.whoami()).id;
    const permissions = await ct.globalPermissions();
    const operator = await loadOperator(ct, me, permissions);
    // Only the operator gets past step 1, and most reads below need their rights (`administer persons`).
    if (!operator.operator) {
        return { operator, categories: { settings: false, access: false, guests: false }, access: null, existingGroupIds: [], apiUserExists: false, settings: 'missing' };
    }
    const moduleId = await ct.moduleId(EXTENSION_KEY);
    if (moduleId === null) throw new ModuleMissingError();
    const listed = permissions['view custom category'].length > 0 ? await ct.categories(moduleId) : [];
    const categories = {} as Record<CategoryName, boolean>;
    for (const name of CATEGORY_NAMES) {
        const id = listed.find((c) => c.name === name)?.id;
        categories[name] = id !== undefined && holdsO1(permissions, id);
    }

    let access: Access | null = null;
    if (categories.access) {
        const read = await store.readAccess();
        if (read.state === 'ok') access = read.value;
    }
    const settings: SetupFacts['settings'] = categories.settings ? (await store.readSettings()).state : 'missing';

    const groupIds = [...new Set([access?.groups.admins.groupId, access?.groups.guestManagers.groupId, session?.admins?.groupId].filter((id): id is number => id !== undefined))];
    const existingGroupIds: number[] = [];
    for (const id of groupIds) {
        try {
            await ct.groupDetails(id);
            existingGroupIds.push(id);
        } catch (error) {
            if (!gone(error)) throw error;
        }
    }
    const apiUser = access?.apiUser?.personId;
    return { operator, categories, access, existingGroupIds, apiUserExists: apiUser === undefined ? false : await apiUserExists(ct, apiUser), settings };
}
