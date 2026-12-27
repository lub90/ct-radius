import { useI18n } from 'vue-i18n';
import { isolate, type useConfirm } from 'ct-extension-utils';
import { ConflictError } from '@/store/repository';
import { AccessChangedError, GroupChangeError, InvalidTargetError, type GroupRole } from './group-change';
import { GroupWithoutRolesError } from './provision/groups';
import { RevokedMoreError } from './repair';

export interface NamedGroup {
    id: number;
    name: string;
}
/** What the person confirms: the new group (no ID for one to be created), the old one and the other role's. */
export interface GroupChangePlan {
    target: { id?: number; name: string };
    old: NamedGroup;
    other: NamedGroup;
}
type ConfirmOptions = Parameters<ReturnType<typeof useConfirm>>[0];

/** `access` isn't what was shown any more: trying again can't help, the page has to be read again. */
export function isStale(e: unknown): boolean {
    const cause = e instanceof GroupChangeError ? e.cause : e;
    return cause instanceof ConflictError || cause instanceof AccessChangedError;
}

/** The texts around `changeGroup`: the question before it, why it stopped, and what the old group still has after it. */
export function useGroupChangeTexts() {
    const { t } = useI18n();
    const roleName = (role: GroupRole) => t(`access.roles.${role}`);
    const otherRole = (role: GroupRole): GroupRole => (role === 'admins' ? 'guestManagers' : 'admins');

    /** The question before a change. It names every group whose rights change or that rights point to. */
    function question(role: GroupRole, { target, old, other }: GroupChangePlan): ConfirmOptions {
        const plan = t('access.change.plan', { name: isolate(target.name), role: roleName(role), old: isolate(old.name), oldId: old.id });
        return {
            title: t('access.change.confirmTitle'),
            text: `${plan} ${t(`access.change.planOther.${role}`, { other: isolate(other.name), otherId: other.id })}`,
            confirmLabel: t('access.change.submit'),
            cancelLabel: t('access.change.cancel'),
            subject: { name: target.name, ...(target.id === undefined ? {} : { detail: `ID ${target.id}` }) },
        };
    }

    /** Why `changeGroup` stopped, and what that means. */
    function failureText(role: GroupRole, e: unknown, oldName: string): string {
        const cause = e instanceof GroupChangeError ? e.cause : e;
        // At `save` the new group has its rights already.
        if (isStale(e)) return e instanceof GroupChangeError && e.step === 'save' ? t('access.change.conflictAfterGrant') : t('access.change.conflict');
        if (cause instanceof InvalidTargetError) {
            return cause.reason === 'same' ? t('access.change.same', { role: roleName(role) }) : t('access.change.other', { role: roleName(otherRole(role)) });
        }
        if (cause instanceof GroupWithoutRolesError) return t('setup.group.noRoles');
        if (e instanceof GroupChangeError && e.step === 'revoke') {
            const left = t('access.change.failedRevoke', { role: roleName(role), old: isolate(oldName) });
            if (!(cause instanceof RevokedMoreError)) return left;
            const ids = cause.ids.join(', ');
            return `${left} ${cause.restored ? t('access.change.revokedMore', { ids }) : t('access.change.revokedMoreLost', { ids })}`;
        }
        if (e instanceof GroupChangeError && (e.step === 'grant' || e.step === 'save')) return t('access.change.failedGrant');
        return t('access.change.failed');
    }

    /** What the old group still has through "all categories" (`GroupChangeResult.keptForAll`); `null` for nothing. */
    const keptText = (rights: readonly string[], oldName: string): string | null =>
        rights.length === 0 ? null : t('access.change.keptForAll', { old: isolate(oldName), rights: rights.join(', ') });

    return { question, failureText, keptText };
}
