import { useI18n } from 'vue-i18n';
import { isolate, useConfirm } from 'ct-extension-utils';
import type { GrantedRight, GrantRecipient } from './grants';

/** Asks once per recipient, naming it and every right it gets. `true` only when all of them were confirmed. */
export function useGrantConfirm(): (recipients: readonly GrantRecipient[]) => Promise<boolean> {
    const { t } = useI18n();
    const confirm = useConfirm();

    function rightText(r: GrantedRight, on: GrantRecipient['managersGroup']): string {
        if (r.managersGroup && on) return r.right + t('access.grant.onManagers', { name: isolate(on.name), id: on.id });
        return r.right + (r.categories.length > 0 ? t('access.grant.on', { categories: r.categories.map((c) => t('access.grant.category', { c })).join(', ') }) : '');
    }
    function detail(r: GrantRecipient): string {
        const id = `ID ${r.id}`;
        if (r.memberCount === undefined) return id;
        return `${id} · ${r.memberCount === null ? t('access.grant.membersUnknown') : t('access.members', { n: r.memberCount }, r.memberCount)}`;
    }

    return async (recipients) => {
        for (const [i, r] of recipients.entries()) {
            const answer = await confirm({
                title: t('access.grant.title', { n: i + 1, total: recipients.length }),
                text: t(`access.grant.text.${r.holder}`, { rights: r.rights.map((right) => rightText(right, r.managersGroup)).join('; ') }),
                confirmLabel: t('access.grant.confirm'),
                cancelLabel: t('access.grant.cancel'),
                subject: { name: r.name, detail: detail(r) },
            });
            if (!answer.confirmed) return false;
        }
        return true;
    };
}
