/**
 * Who gets which rights, for the confirmation before a grant (docs/superpowers/specs/2026-12-25-wizard-rights-design.md):
 * the recipients of `access` with name, ID and member count, and the rights as the table or a repair gives them.
 */
import { CtForbiddenError, type CtApi } from 'ct-utils';
import type { Access } from '@/model/schemas';
import type { RightsFinding, TableHolder } from './check-rights';
import { CATEGORY_NAMES, rightKey, rowsFor, type CategoryName } from './rights';

/** One right with everything it applies to: categories, or the managers group; neither for a flag. */
export interface GrantedRight {
    right: string;
    categories: CategoryName[];
    managersGroup: boolean;
}

export interface GrantRecipient {
    holder: TableHolder;
    id: number;
    name: string;
    /** Groups only; `null`: ChurchTools doesn't let the operator read it. */
    memberCount?: number | null;
    rights: GrantedRight[];
    /** The group the rights with `managersGroup` apply to; set when there is one. */
    managersGroup?: { id: number; name: string };
}

export type RightsByHolder = Partial<Record<TableHolder, GrantedRight[]>>;

const HOLDERS: readonly TableHolder[] = ['admins', 'guestManagers', 'apiUser'];

function merged(list: { right: string; categories: readonly CategoryName[]; managersGroup: boolean }[]): GrantedRight[] {
    return [...new Set(list.map((r) => r.right))].map((right) => {
        const same = list.filter((r) => r.right === right);
        return {
            right,
            categories: CATEGORY_NAMES.filter((c) => same.some((r) => r.categories.includes(c))),
            managersGroup: same.some((r) => r.managersGroup),
        };
    });
}

/** Everything the table gives the three recipients (the wizard's step 7). */
export function tableRights(): RightsByHolder {
    return Object.fromEntries(
        HOLDERS.map((holder) => [
            holder,
            merged(rowsFor(holder).map((r) => ({ right: rightKey(r), categories: Array.isArray(r.on) ? r.on : [], managersGroup: r.on === 'managersGroup' }))),
        ]),
    );
}

/** The missing rights a repair grants (as `repairChanges`: no API user yet and a group without roles are skipped). */
export function missingRights(findings: readonly RightsFinding[], access: Access): RightsByHolder {
    const out: RightsByHolder = {};
    for (const holder of HOLDERS) {
        if (holder === 'apiUser' && !access.apiUser) continue;
        const missing = findings.filter((f) => f.kind === 'missing' && f.holder === holder && (holder === 'apiUser' || f.roleId !== undefined));
        if (missing.length === 0) continue;
        const onManagers = new Set(rowsFor(holder).filter((r) => r.on === 'managersGroup').map(rightKey));
        out[holder] = merged(missing.map((f) => ({ right: f.right, categories: f.category ? [f.category] : [], managersGroup: onManagers.has(f.right) })));
    }
    return out;
}

/** A group's name and member count; a group the operator may not see still has a name, but no count. */
export async function groupInfo(ct: CtApi, id: number): Promise<{ id: number; name: string; memberCount: number | null }> {
    try {
        const g = await ct.group(id);
        return { id, name: g.name, memberCount: g.memberCount };
    } catch (error) {
        if (!(error instanceof CtForbiddenError)) throw error;
        return { id, name: (await ct.groupDetails(id)).name, memberCount: null };
    }
}

export async function personName(ct: CtApi, id: number): Promise<string> {
    const login = await ct.personLogin(id);
    return `${login.firstName} ${login.lastName}`.trim();
}

/** The same groups, API user and revision. The revision alone isn't enough: a value written by hand can keep it. */
export function sameAccess(a: Access, b: Access): boolean {
    return (
        a.revision === b.revision &&
        a.groups.admins.groupId === b.groups.admins.groupId &&
        a.groups.guestManagers.groupId === b.groups.guestManagers.groupId &&
        a.apiUser?.personId === b.apiUser?.personId
    );
}

/** The recipients of `rights` in `access`. Rejects when one (or the managers group a right applies to) can't be read or has no name: then nothing may be granted. */
export async function loadRecipients(ct: CtApi, access: Access, rights: RightsByHolder): Promise<GrantRecipient[]> {
    const out: GrantRecipient[] = [];
    for (const holder of HOLDERS) {
        const list = rights[holder];
        if (!list || list.length === 0) continue;
        let recipient: GrantRecipient;
        if (holder === 'apiUser') {
            if (!access.apiUser) throw new Error('access names no API user yet');
            const id = access.apiUser.personId;
            recipient = { holder, id, name: await personName(ct, id), rights: list };
        } else {
            recipient = { holder, ...(await groupInfo(ct, access.groups[holder].groupId)), rights: list };
        }
        if (list.some((r) => r.managersGroup)) {
            const { id, name } = await groupInfo(ct, access.groups.guestManagers.groupId);
            recipient.managersGroup = { id, name };
        }
        for (const named of [recipient, recipient.managersGroup]) if (named && named.name.trim() === '') throw new Error(`${named.id} has no name`);
        out.push(recipient);
    }
    return out;
}
