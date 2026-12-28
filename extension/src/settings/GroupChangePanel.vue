<script setup lang="ts">
// Adapted from ct-pass-store extension/src/views/settings/GroupChangePanel.vue (no members picker, no group delete)
/**
 * „Gruppe ändern“ for one card of the access page (operator only). The operator creates a new group (a new admins
 * group gets them as its first member) or names an existing one by its ID, which is looked up with `ct.group`. A
 * question names the old, the new and the other role's group, then `changeGroup` runs: grant → `access` → revoke on the old group.
 *
 * A failure after `access` was saved keeps the panel open with „Fortsetzen“, which runs the change again with the same
 * confirmation (`shown`); a new group created by a failed try is used as the existing group on the next one. When
 * `access` changed since the page read it, nothing is written and the page reads again on „Abbrechen“.
 */
import { computed, reactive, ref, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';
import { CtForbiddenError, CtHttpError } from 'ct-utils';
import { ChoiceCard, Field, isolate, useConfirm } from 'ct-extension-utils';
import { useServices } from '@/app/services';
import type { Access } from '@/model/schemas';
import { changeGroup, GroupChangeError, type GroupRole } from '@/setup/group-change';
import type { GroupChoice } from '@/setup/provision/groups';
import type { RightIds } from '@/setup/rights';
import { isStale, useGroupChangeTexts } from '@/setup/useGroupChangeTexts';

const props = defineProps<{ role: GroupRole; access: Access; oldName: string; otherName: string; categories: RightIds['categories'] | null }>();
/** `done`: what the old group still has, if anything. `cancel`: `stale` when `access` changed, so the page reads again. */
const emit = defineEmits<{ done: [warning: string | null]; cancel: [stale: boolean] }>();
const { t } = useI18n();
const { ct, store } = useServices();
const confirm = useConfirm();
const texts = useGroupChangeTexts();

const other = computed<GroupRole>(() => (props.role === 'admins' ? 'guestManagers' : 'admins'));
const roleName = (role: GroupRole) => t(`access.roles.${role}`);

const choice = reactive({
    kind: 'new' as 'new' | 'existing',
    name: t(`access.change.defaultNames.${props.role}`),
    idText: '',
    found: null as { id: number; name: string; memberCount: number } | 'missing' | 'failed' | 'bad' | null,
});
/** What the question named: the groups the change starts from and the old one's name, whatever the page loads meanwhile. */
interface Start {
    shown: Access['groups'];
    oldName: string;
}
const running = ref(false);
const error = ref<string | null>(null);
/** `access` holds the new group already; the revoke on the old one is left. */
const remaining = shallowRef<{ start: Start; to: number } | null>(null);
/** A new group an earlier try created: it may lack its members. */
let createdId: number | undefined;
/** `access` isn't what this page shows any more. */
const stale = ref(false);

async function lookup(): Promise<void> {
    const text = choice.idText.trim();
    choice.found = null;
    if (!/^\d+$/.test(text) || Number(text) < 1) {
        choice.found = 'bad';
        return;
    }
    try {
        const g = await ct.group(Number(text));
        if (choice.idText.trim() === text) choice.found = { id: g.id, name: g.name, memberCount: g.memberCount };
    } catch (e) {
        if (choice.idText.trim() !== text) return;
        choice.found = e instanceof CtForbiddenError || (e instanceof CtHttpError && e.status === 404) ? 'missing' : 'failed';
    }
}
const found = computed(() => (typeof choice.found === 'object' && choice.found !== null && String(choice.found.id) === choice.idText.trim() ? choice.found : null));
const lookupText = computed(() => {
    if (choice.found === 'bad') return t('access.change.badId');
    if (choice.found === 'missing') return t('access.change.notFound');
    if (choice.found === 'failed') return t('access.change.lookupError');
    return '';
});

/** Why the chosen existing group can't be used, if it can't. */
const refusal = computed<string | null>(() => {
    if (choice.kind !== 'existing' || !found.value) return null;
    if (found.value.id === props.access.groups[props.role].groupId) return t('access.change.same', { role: roleName(props.role) });
    if (found.value.id === props.access.groups[other.value].groupId) return t('access.change.other', { role: roleName(other.value) });
    return null;
});
const newName = computed(() => (choice.kind === 'new' ? choice.name.trim() : (found.value?.name ?? '')));
const valid = computed(() => props.categories !== null && (choice.kind === 'new' ? newName.value !== '' : found.value !== null && refusal.value === null));

async function rightIds(shown: Access['groups']): Promise<RightIds> {
    if (!props.categories) throw new Error('The category IDs are not known');
    return { catalog: await ct.permissionDefinitions(), categories: props.categories, managersGroupId: shown.guestManagers.groupId };
}

async function run(target: GroupChoice, start: Start): Promise<void> {
    running.value = true;
    error.value = null;
    try {
        const created = target.kind === 'new' || target.groupId === createdId;
        const members = created && props.role === 'admins' ? [(await ct.whoami()).id] : [];
        const { keptForAll } = await changeGroup(ct, store, props.role, target, await rightIds(start.shown), { shown: start.shown, members });
        remaining.value = null;
        emit('done', texts.keptText(keptForAll, start.oldName));
    } catch (e) {
        error.value = texts.failureText(props.role, e, start.oldName);
        stale.value ||= isStale(e);
        if (e instanceof GroupChangeError) createdId = e.createdGroupId ?? createdId;
        if (e instanceof GroupChangeError && e.step === 'revoke' && e.newGroupId !== undefined) {
            remaining.value = { start, to: e.newGroupId };
        } else if (e instanceof GroupChangeError && e.createdGroupId !== undefined) {
            // The next try uses the group created now instead of creating a second one.
            const name = newName.value;
            choice.kind = 'existing';
            choice.idText = String(e.createdGroupId);
            choice.found = { id: e.createdGroupId, name, memberCount: target.kind === 'new' && props.role === 'admins' ? 1 : 0 };
            error.value = `${error.value} ${t('access.change.reused', { name: isolate(name) })}`;
        }
    } finally {
        running.value = false;
    }
}

async function submit(): Promise<void> {
    if (!valid.value || running.value) return;
    const name = newName.value;
    const target: GroupChoice = choice.kind === 'new' ? { kind: 'new', name } : { kind: 'existing', groupId: found.value!.id };
    const start: Start = { shown: props.access.groups, oldName: props.oldName };
    const answer = await confirm(
        texts.question(props.role, {
            target: { name, ...(target.kind === 'existing' ? { id: target.groupId } : {}) },
            old: { id: start.shown[props.role].groupId, name: start.oldName },
            other: { id: start.shown[other.value].groupId, name: props.otherName },
        }),
    );
    if (!answer.confirmed) return;
    await run(target, start);
}

async function resume(): Promise<void> {
    const left = remaining.value;
    if (!left || running.value) return;
    await run({ kind: 'existing', groupId: left.to }, left.start);
}
</script>

<template>
    <section
        class="rg-groupchange"
        data-test="group-change"
    >
        <h3 class="rg-groupchange__title">
            {{ t('access.change.title', { role: roleName(role) }) }}
        </h3>
        <template v-if="!remaining">
            <div class="rg-groupchange__choices">
                <ChoiceCard
                    v-model="choice.kind"
                    value="new"
                    :name="`rg-groupchange-${role}`"
                    :label="t('access.change.new')"
                    :help="role === 'admins' ? t('access.change.newHelpAdmins') : t('access.change.newHelpManagers')"
                />
                <ChoiceCard
                    v-model="choice.kind"
                    value="existing"
                    :name="`rg-groupchange-${role}`"
                    :label="t('access.change.existing')"
                    :help="t('access.change.existingHelp')"
                />
            </div>
            <Field
                v-if="choice.kind === 'new'"
                :label="t('access.change.name')"
            >
                <template #default="{ id, describedby, invalid }">
                    <input
                        :id="id"
                        v-model="choice.name"
                        type="text"
                        data-test="group-name"
                        :aria-describedby="describedby"
                        :aria-invalid="invalid"
                    >
                </template>
            </Field>
            <template v-else>
                <Field
                    :label="t('access.change.groupId')"
                    :help="t('access.change.groupIdHelp')"
                    :error="lookupText || refusal || undefined"
                >
                    <template #default="{ id, describedby, invalid }">
                        <div class="rg-groupchange__lookup">
                            <input
                                :id="id"
                                v-model="choice.idText"
                                type="text"
                                inputmode="numeric"
                                data-test="group-id"
                                :aria-describedby="describedby"
                                :aria-invalid="invalid"
                                @keydown.enter.prevent="lookup()"
                            >
                            <button
                                type="button"
                                class="ceu-btn ceu-btn--ghost"
                                data-test="lookup"
                                @click="lookup()"
                            >
                                {{ t('access.change.lookup') }}
                            </button>
                        </div>
                    </template>
                </Field>
                <p
                    v-if="found"
                    class="rg-groupchange__found"
                >
                    {{ t('access.group', { name: found.name }) }} · {{ t('access.members', { n: found.memberCount }, found.memberCount) }}
                </p>
            </template>
        </template>
        <p
            v-if="error"
            class="rg-groupchange__error"
            role="alert"
        >
            {{ error }}
        </p>
        <div class="ceu-form-actions">
            <button
                v-if="remaining"
                type="button"
                class="ceu-btn ceu-btn--primary"
                :disabled="running"
                @click="resume()"
            >
                {{ t('access.change.resume') }}
            </button>
            <button
                v-else
                type="button"
                class="ceu-btn ceu-btn--primary"
                data-test="change-submit"
                :disabled="!valid || running"
                @click="submit()"
            >
                {{ t('access.change.submit') }}
            </button>
            <button
                type="button"
                class="ceu-btn ceu-btn--ghost"
                :disabled="running"
                @click="emit('cancel', remaining !== null || stale)"
            >
                {{ t('access.change.cancel') }}
            </button>
        </div>
    </section>
</template>

<style scoped>
.rg-groupchange {
    display: flex;
    flex-direction: column;
    gap: var(--ceu-space-3);
    margin-top: var(--ceu-space-3);
    padding-top: var(--ceu-space-3);
    border-top: 1px solid var(--ceu-divider);
}
.rg-groupchange__title {
    margin: 0;
    font-size: var(--ceu-size);
}
.rg-groupchange__choices {
    display: flex;
    flex-direction: column;
    gap: var(--ceu-space-2);
}
.rg-groupchange__lookup {
    display: flex;
    gap: var(--ceu-space-2);
}
.rg-groupchange__found {
    margin: 0;
}
.rg-groupchange__error {
    margin: 0;
    color: var(--ceu-danger);
}
</style>
