import { CtHttpError, type CtApi } from 'ct-utils';
import type { Access } from '@/model/schemas';
import type { RadiusStore } from '@/store/repository';
import { writeAccess } from './groups';

/**
 * Step 5 (spec 8.5): the existing person whose token the ct-radius server uses, stored in `access.apiUser`. The wizard
 * never creates or changes this person; its rights (R0, R1) are granted in step 7. Needs `access` with both groups.
 */
export function saveApiUser(store: Pick<RadiusStore, 'readAccess' | 'saveAccess'>, personId: number): Promise<Access> {
    return writeAccess(store, { apiUser: { personId } });
}

/** Whether ChurchTools still has the person (`404`: deleted). Other errors are the caller's. Needs `administer persons`. */
export async function apiUserExists(ct: CtApi, personId: number): Promise<boolean> {
    try {
        await ct.personLogin(personId);
        return true;
    } catch (error) {
        if (error instanceof CtHttpError && error.status === 404) return false;
        throw error;
    }
}
