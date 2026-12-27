<script setup lang="ts">
// Adapted from ct-pass-store extension/src/views/settings/AccessView.vue (no machine clients, no duplicates chooser)
/**
 * „Zugriff“ (spec 8.4, 8.6). Admins see the two groups of `access` (name, active member count, a link to the group in
 * ChurchTools) and the ct-radius API user. The rights check reads rights only the operator may read, so it runs for
 * the operator only, and only the operator gets „Gruppe ändern“, „Reparieren“ (asks per recipient, then grants the missing table rights,
 * `save` only) and „Recht entziehen“ per extra right (asks first; one ID, `revokeOne`). After every repair or revoke the
 * check runs again. Ruling R10: while `access` names no API user, an extra right held by a person gets no revoke
 * button (it could be the API user to be), only the hint to change it in ChurchTools.
 *
 * Every group and person name is ChurchTools data, shown as plain text.
 */
import { computed, onBeforeUnmount, ref, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';
import { CtForbiddenError, CtHttpError, instanceBaseUrl } from 'ct-utils';
import { Banner, PageHeader, Pill, StatusLine, isolate, useConfirm } from 'ct-extension-utils';
import { useServices } from '@/app/services';
import { useAppStateHandle } from '@/app/useAppState';
import type { Access } from '@/model/schemas';
import { checkRights, loadRightsInput, type RightsFinding } from '@/setup/check-rights';
import type { GroupRole } from '@/setup/group-change';
import { loadRecipients, missingRights, sameAccess } from '@/setup/grants';
import { AlreadyChangedError, repairChanges, RevokedMoreError, revokeOne, RevokeUnverifiedError } from '@/setup/repair';
import type { RightIds } from '@/setup/rights';
import { useGrantConfirm } from '@/setup/useGrantConfirm';
import type { Read } from '@/store/repository';
import GroupChangePanel from './GroupChangePanel.vue';

type GroupView = { state: 'loading' } | { state: 'ok'; name: string; count: number } | { state: 'gone' | 'hidden' | 'error' };
type CheckState = { state: 'idle' | 'running' | 'failed' } | { state: 'done'; findings: RightsFinding[]; ids: RightIds; access: Access };
interface Notice {
    kind: 'info' | 'error';
    text: string;
}

const ROLES: readonly GroupRole[] = ['admins', 'guestManagers'];

const { t } = useI18n();
const { ct, store, ctBaseUrl } = useServices();
const app = useAppStateHandle();
const confirm = useConfirm();
const confirmGrants = useGrantConfirm();

const operator = computed(() => app.operator.value);
const base = (ctBaseUrl ?? instanceBaseUrl()).replace(/\/+$/, '');
const groupUrl = (groupId: number) => `${base}/groups/${groupId}`;

const read = shallowRef<Read<Access> | null>(null);
const loadFailed = ref(false);
const groups = ref<Partial<Record<GroupRole, GroupView>>>({});
/** `null`: not readable (shown by ID). */
const apiUserName = ref<string | null>(null);
const check = shallowRef<CheckState>({ state: 'idle' });
const notice = ref<Notice | null>(null);
const busy = ref(false);
/** The role whose „Gruppe ändern“ is open. */
const changing = ref<GroupRole | null>(null);

const value = computed(() => (read.value?.state === 'ok' ? read.value.value : null));

let run = 0;
let alive = true;
onBeforeUnmount(() => {
    alive = false;
});

async function load(): Promise<void> {
    const mine = ++run;
    loadFailed.value = false;
    try {
        const r = await store.readAccess();
        if (mine !== run) return;
        read.value = r;
        if (r.state !== 'ok') return;
        void loadGroups(r.value, mine);
        void loadApiUser(r.value, mine);
        if (operator.value) void runCheck(r.value);
    } catch {
        if (mine === run) loadFailed.value = true;
    }
}

async function loadGroups(access: Access, mine: number): Promise<void> {
    groups.value = { admins: { state: 'loading' }, guestManagers: { state: 'loading' } };
    await Promise.all(
        ROLES.map(async (role) => {
            let view: GroupView;
            try {
                const g = await ct.group(access.groups[role].groupId);
                view = { state: 'ok', name: g.name, count: g.memberCount };
            } catch (e) {
                view = { state: e instanceof CtHttpError && e.status === 404 ? 'gone' : e instanceof CtForbiddenError ? 'hidden' : 'error' };
            }
            if (mine === run) groups.value = { ...groups.value, [role]: view };
        }),
    );
}

/** The person as admins see it; the operator also reads the login name (`administer persons`). */
async function loadApiUser(access: Access, mine: number): Promise<void> {
    apiUserName.value = null;
    const id = access.apiUser?.personId;
    if (id === undefined) return;
    let name: string | null = null;
    try {
        name = (await ct.person(id)).name || null;
    } catch {
        if (operator.value) {
            try {
                const login = await ct.personLogin(id);
                name = `${login.firstName} ${login.lastName}`.trim() || null;
            } catch {
                name = null;
            }
        }
    }
    if (mine === run) apiUserName.value = name;
}

function categories(): RightIds['categories'] | null {
    const c = app.categoryIds.value;
    return c.settings === null || c.access === null || c.guests === null ? null : { settings: c.settings, access: c.access, guests: c.guests };
}

let checkRun = 0;
async function runCheck(access: Access | null = value.value): Promise<void> {
    if (!access || !operator.value) return;
    const mine = ++checkRun;
    check.value = { state: 'running' };
    try {
        const cats = categories();
        if (!cats) throw new Error('The category IDs are not known');
        const ids: RightIds = { catalog: await ct.permissionDefinitions(), categories: cats, managersGroupId: access.groups.guestManagers.groupId };
        const findings = checkRights(await loadRightsInput(ct, ids, access));
        if (mine === checkRun && alive) check.value = { state: 'done', findings, ids, access };
    } catch {
        if (mine === checkRun && alive) check.value = { state: 'failed' };
    }
}

/** The holder for the app's own sentences: a ChurchTools name isolated (`plain`: for a place of its own). */
const holderName = (h: RightsFinding['holder'], plain = false): string => {
    if (typeof h === 'string') return t(`access.check.holders.${h}`);
    return plain ? h.name : isolate(h.name);
};
const onText = (f: RightsFinding): string => {
    if (f.category) return t('access.check.on', { category: f.category });
    return f.revoke?.dataId?.[0] === -1 ? t('access.check.onAll') : '';
};
function findingText(f: RightsFinding): string {
    const params = { holder: holderName(f.holder), right: f.right, on: onText(f) };
    if (f.kind === 'group-missing') return t('access.check.groupMissing', params);
    if (f.kind === 'missing') return t('access.check.missing', params);
    if (f.kind === 'unknown') return typeof f.holder !== 'string' && f.holder.name === '' ? t('access.check.unknownHolder', params) : t('access.check.unknown', params);
    return t('access.check.extra', params);
}

/** Ruling R10: no revoke from a person while `access` names no API user (it could be the API user to be). */
function revocable(f: RightsFinding, access: Access): boolean {
    if (f.kind !== 'extra' || !f.revoke) return false;
    const person = f.revoke.domainType === 'person' || (typeof f.holder !== 'string' && f.holder.personId !== undefined);
    return !(person && access.apiUser === undefined);
}

interface Item {
    key: string;
    text: string;
    finding: RightsFinding;
    revocable: boolean;
    /** An extra right that can only be changed in ChurchTools. */
    hint: boolean;
}
/** The findings that aren't ok, one line per text (a group with several roles has the same finding per role). */
const items = computed<Item[]>(() => {
    const c = check.value;
    if (c.state !== 'done') return [];
    const out: Item[] = [];
    for (const f of c.findings) {
        if (f.kind === 'ok') continue;
        const text = findingText(f);
        const key = `${text}|${JSON.stringify(f.revoke ?? null)}`;
        if (out.some((i) => i.key === key)) continue;
        const can = revocable(f, c.access);
        out.push({ key, text, finding: f, revocable: can, hint: f.kind === 'extra' && !can });
    }
    return out;
});
const repairs = computed(() => (check.value.state === 'done' ? repairChanges(check.value.findings, check.value.ids, check.value.access) : []));

async function repair(): Promise<void> {
    const changes = repairs.value;
    if (busy.value || changes.length === 0) return;
    // Grant only (spec 8.6): never anything but `save`.
    if (changes.some((c) => c.operation !== 'save')) return;
    const c = check.value;
    if (c.state !== 'done') return;
    busy.value = true;
    notice.value = null;
    let changed = false;
    try {
        let recipients;
        try {
            recipients = await loadRecipients(ct, c.access, missingRights(c.findings, c.access));
        } catch {
            notice.value = { kind: 'error', text: t('access.grant.unreadable') };
            return;
        }
        if (!alive || !(await confirmGrants(recipients)) || !alive) return;
        const now = await store.readAccess();
        if (now.state !== 'ok' || !sameAccess(now.value, c.access)) {
            changed = true;
            notice.value = { kind: 'error', text: t('access.grant.changed') };
        } else {
            await ct.applyPermissions(changes);
            notice.value = { kind: 'info', text: t('access.check.repaired') };
        }
    } catch {
        notice.value = { kind: 'error', text: t('access.check.repairError') };
    } finally {
        busy.value = false;
    }
    await (changed ? load() : runCheck());
}

/** What a failed `revokeOne` means for the person. */
function revokeFailure(e: unknown): Notice {
    if (e instanceof AlreadyChangedError) return { kind: 'info', text: t('access.check.revokeAlready') };
    if (e instanceof RevokedMoreError) return { kind: 'error', text: e.restored ? t('access.check.revokeRestored') : t('access.check.revokeNotRestored') };
    if (e instanceof RevokeUnverifiedError) return { kind: 'error', text: t('access.check.revokeUnverified') };
    return { kind: 'error', text: t('access.check.revokeError') };
}

async function revoke(item: Item): Promise<void> {
    if (busy.value || !item.revocable) return;
    const f = item.finding;
    busy.value = true;
    try {
        const answer = await confirm({
            title: t('access.check.revokeTitle'),
            text: t('access.check.revokeText', { holder: holderName(f.holder), right: f.right, on: onText(f) }),
            confirmLabel: t('access.check.revoke'),
            cancelLabel: t('access.check.cancel'),
            danger: true,
            subject: { name: holderName(f.holder, true), detail: `${f.right}${onText(f)}` },
        });
        if (!answer.confirmed || !alive) return;
        notice.value = null;
        try {
            await revokeOne(ct, f);
            notice.value = { kind: 'info', text: t('access.check.revoked') };
        } catch (e) {
            notice.value = revokeFailure(e);
        }
        await runCheck();
    } finally {
        busy.value = false;
    }
}

const groupName = (role: GroupRole): string => {
    const view = groups.value[role];
    return view?.state === 'ok' ? view.name : String(value.value?.groups[role].groupId ?? '');
};
const groupError = (role: GroupRole, view: GroupView): string => {
    const id = value.value?.groups[role].groupId;
    if (view.state === 'gone') return t('access.groupGone', { id });
    if (view.state === 'hidden') return t('access.groupHidden', { id });
    return t('access.groupError', { id });
};

function startChange(role: GroupRole): void {
    notice.value = null;
    changing.value = role;
}
async function changeDone(warning: string | null): Promise<void> {
    changing.value = null;
    await Promise.all([load(), app.reload()]);
    if (alive) notice.value = warning ? { kind: 'error', text: `${t('access.change.done')} ${warning}` } : { kind: 'info', text: t('access.change.done') };
}
function changeCancelled(stale: boolean): void {
    changing.value = null;
    if (stale) void load();
}

void load();
</script>

<template>
    <p>
        <RouterLink
            to="/settings"
            class="ceu-link"
        >
            {{ t('settings.back') }}
        </RouterLink>
    </p>
    <PageHeader
        icon="shield"
        :title="t('access.title')"
        :intro="t('access.intro')"
    />
    <div class="rg-access">
        <Banner
            kind="warning"
            data-test="warning"
        >
            <p>{{ t('access.warning') }}</p>
        </Banner>
        <Banner
            v-if="loadFailed || (read && read.state !== 'ok')"
            kind="error"
        >
            {{ t('access.loadError') }}
        </Banner>
        <StatusLine
            v-else-if="read === null"
            kind="loading"
            :text="t('state.loading')"
        />
        <template v-if="value">
            <p
                v-if="notice"
                class="rg-access__notice"
                :class="`rg-access__notice--${notice.kind}`"
                :role="notice.kind === 'error' ? 'alert' : 'status'"
                data-test="notice"
            >
                {{ notice.text }}
            </p>
            <div
                v-for="role in ROLES"
                :key="role"
                class="rg-access__card"
                :data-test="`group-${role}`"
            >
                <h2 class="rg-access__heading">
                    {{ t(`access.roles.${role}`) }}
                </h2>
                <p v-if="groups[role]?.state === 'ok'">
                    <bdi>{{ t('access.group', { name: groups[role].name }) }}</bdi>
                    ·
                    {{ t('access.members', { n: groups[role].count }, groups[role].count) }}
                </p>
                <p
                    v-else-if="groups[role] && groups[role].state !== 'loading'"
                    role="alert"
                >
                    {{ groupError(role, groups[role]) }}
                </p>
                <p
                    v-else
                    class="rg-muted"
                >
                    {{ t('state.loading') }}
                </p>
                <p class="rg-muted">
                    {{ t('access.membersHint') }}
                    <a
                        class="ceu-link"
                        :href="groupUrl(value.groups[role].groupId)"
                        target="_blank"
                        rel="noopener noreferrer"
                    >{{ t('access.openInCt') }}</a>
                </p>
                <div
                    v-if="operator && changing !== role"
                    class="ceu-form-actions"
                >
                    <button
                        type="button"
                        class="ceu-btn ceu-btn--ghost"
                        :disabled="changing !== null"
                        @click="startChange(role)"
                    >
                        {{ t('access.changeGroup') }}
                    </button>
                </div>
                <GroupChangePanel
                    v-if="operator && changing === role"
                    :role="role"
                    :access="value"
                    :old-name="groupName(role)"
                    :other-name="groupName(role === 'admins' ? 'guestManagers' : 'admins')"
                    :categories="categories()"
                    @done="changeDone"
                    @cancel="changeCancelled"
                />
            </div>
            <div
                class="rg-access__card"
                data-test="api-user"
            >
                <h2 class="rg-access__heading">
                    {{ t('access.apiUser.title') }}
                </h2>
                <p v-if="value.apiUser">
                    <bdi>{{ apiUserName ?? t('access.apiUser.person', { id: value.apiUser.personId }) }}</bdi>
                </p>
                <p v-else>
                    {{ t('access.apiUser.none') }}
                </p>
                <p class="rg-muted">
                    {{ t('access.apiUser.text') }}
                </p>
            </div>
            <div
                class="rg-access__card"
                data-test="rights-check"
            >
                <h2 class="rg-access__heading">
                    {{ t('access.check.title') }}
                </h2>
                <p
                    v-if="!operator"
                    class="rg-muted"
                >
                    {{ t('access.check.operatorOnly') }}
                </p>
                <template v-else>
                    <StatusLine
                        v-if="check.state === 'running'"
                        kind="loading"
                        :text="t('access.check.running')"
                    />
                    <p
                        v-else-if="check.state === 'failed'"
                        role="alert"
                    >
                        {{ t('access.check.failed') }}
                    </p>
                    <template v-else-if="check.state === 'done'">
                        <p>
                            <Pill :kind="items.length === 0 ? 'ok' : 'warning'">
                                {{ items.length === 0 ? t('access.check.ok') : t('access.check.issues', { n: items.length }, items.length) }}
                            </Pill>
                        </p>
                        <ul
                            v-if="items.length > 0"
                            class="rg-access__findings"
                        >
                            <li
                                v-for="item in items"
                                :key="item.key"
                                class="rg-access__finding"
                            >
                                <span>{{ item.text }}</span>
                                <span
                                    v-if="item.hint"
                                    class="rg-muted"
                                > {{ t('access.check.fixInCt') }}</span>
                                <button
                                    v-if="item.revocable"
                                    type="button"
                                    class="ceu-btn ceu-btn--danger"
                                    :disabled="busy"
                                    @click="revoke(item)"
                                >
                                    {{ t('access.check.revoke') }}
                                </button>
                            </li>
                        </ul>
                        <template v-if="repairs.length > 0">
                            <p class="rg-muted">
                                {{ t('access.check.repairHelp') }}
                            </p>
                        </template>
                    </template>
                    <div class="ceu-form-actions">
                        <button
                            v-if="check.state === 'done' && repairs.length > 0"
                            type="button"
                            class="ceu-btn ceu-btn--primary"
                            :disabled="busy"
                            @click="repair()"
                        >
                            {{ t('access.check.repair') }}
                        </button>
                        <button
                            type="button"
                            class="ceu-btn ceu-btn--ghost"
                            :disabled="busy || check.state === 'running'"
                            @click="runCheck()"
                        >
                            {{ t('access.check.run') }}
                        </button>
                    </div>
                </template>
            </div>
        </template>
    </div>
</template>

<style scoped>
.rg-access {
    display: flex;
    flex-direction: column;
    gap: var(--ceu-space-4);
    margin-top: var(--ceu-space-5);
    max-width: 40rem;
}
.rg-access__card {
    padding: var(--ceu-space-4);
    border: 1px solid var(--ceu-divider);
    border-radius: var(--ceu-radius-lg);
    background: var(--ceu-surface);
    box-shadow: var(--ceu-shadow-card);
    overflow-wrap: anywhere;
}
.rg-access__card > p {
    margin: var(--ceu-space-2) 0;
}
.rg-access__heading {
    margin: 0 0 var(--ceu-space-2);
    font-size: var(--ceu-size);
    font-weight: var(--ceu-weight-strong);
}
.rg-access__findings {
    display: flex;
    flex-direction: column;
    gap: var(--ceu-space-2);
    margin: var(--ceu-space-3) 0;
    padding-left: var(--ceu-space-5);
}
.rg-access__finding {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--ceu-space-2);
}
.rg-access__notice {
    margin: 0;
}
.rg-access__notice--error {
    color: var(--ceu-danger);
}
.rg-muted {
    color: var(--ceu-text-muted);
}
</style>
