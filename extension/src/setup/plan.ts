// Adapted from ct-pass-store extension/src/setup/plan.ts (the seven steps of ct-radius)
/**
 * The setup planner (spec 8.5): which step comes next, from what ChurchTools has now and what the in-memory session
 * holds. Pure; a reload or a second tab is the normal path, so ChurchTools wins over the session wherever it can answer.
 */
import type { Access, Settings } from '@/model/schemas';
import type { Read } from '@/store/repository';
import type { OperatorStatus } from './provision/operator';
import type { CategoryName } from './rights';
import type { SetupSession } from './session';

export type StepId = 'requirements' | 'categories' | 'admins' | 'managers' | 'apiUser' | 'settings' | 'done';
export const STEPS: readonly StepId[] = ['requirements', 'categories', 'admins', 'managers', 'apiUser', 'settings', 'done'];

export interface SetupFacts {
    operator: OperatorStatus;
    /** A category counts only when it exists and the operator holds O1 on it (they can read and write it). */
    categories: Record<CategoryName, boolean>;
    /** The stored `access` value (`ok` only); `null` while it isn't written or can't be used. */
    access: Access | null;
    /** Of the group IDs in `access` (and the session's admin group), those ChurchTools still has. */
    existingGroupIds: number[];
    /** `access.apiUser` names a person ChurchTools still has. */
    apiUserExists: boolean;
    settings: Read<Settings>['state'];
}

/** The admin group to use: the stored one while ChurchTools has it, else this session's choice of step 3. */
export function adminsGroupId(facts: SetupFacts, session: SetupSession): number | undefined {
    const has = (id: number) => facts.existingGroupIds.includes(id);
    const stored = facts.access?.groups.admins.groupId;
    if (stored !== undefined && has(stored)) return stored;
    const chosen = session.admins?.groupId;
    return chosen !== undefined && has(chosen) ? chosen : undefined;
}

export function nextStep(facts: SetupFacts, session: SetupSession): StepId {
    if (!facts.operator.operator) return 'requirements';
    if (Object.values(facts.categories).some((ready) => !ready)) return 'categories';
    const groups = facts.access?.groups;
    const bothStored = groups !== undefined && [groups.admins.groupId, groups.guestManagers.groupId].every((id) => facts.existingGroupIds.includes(id));
    if (!bothStored) return adminsGroupId(facts, session) === undefined ? 'admins' : 'managers';
    if (!facts.access?.apiUser || !facts.apiUserExists) return 'apiUser';
    // Step 6 is always shown once per run (prefilled): its values are written only by step 7.
    return session.settings === undefined ? 'settings' : 'done';
}
