// Adapted from ct-pass-store extension/src/setup/provision/operator.ts
import type { OriginEntry, Permissions } from 'ct-utils';

/**
 * The operator (spec section 5): a ChurchTools super admin who has also granted themselves `view` and
 * `create custom category` of the module. Only they run the wizard. Display only: ChurchTools decides every request.
 */
export interface OperatorStatus {
    operator: boolean;
    superAdmin: boolean;
    /** The rights of the two that the person doesn't hold themselves. */
    missing: ('view' | 'create custom category')[];
}

const OPERATOR_RIGHTS = ['view', 'create custom category'] as const;

/**
 * `origins` are the person's own rights with where each comes from (`'forbidden'`: ChurchTools refused the call, which
 * only admins may make). A super admin is whoever has the `superAdmin` origin on any right.
 */
export function operatorStatus(permissions: Permissions, origins: OriginEntry[] | 'forbidden'): OperatorStatus {
    const missing = OPERATOR_RIGHTS.filter((right) => permissions[right] !== true);
    const superAdmin = origins !== 'forbidden' && origins.some((o) => o.originTypes.includes('superAdmin'));
    return { operator: superAdmin && missing.length === 0, superAdmin, missing };
}

/** `isOperator`: true when the person is a super admin holding both module rights. */
export const isOperator = (permissions: Permissions, origins: OriginEntry[] | 'forbidden'): boolean =>
    operatorStatus(permissions, origins).operator;
