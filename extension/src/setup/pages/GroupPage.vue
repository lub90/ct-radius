<script setup lang="ts">
/**
 * Steps 3 „Admin-Gruppe“ and 4 „WLAN-Verwalter-Gruppe“ (spec 8.5, 8.6): a new group or an existing one. The groups
 * that already hold the role's marker right (`suggestGroups`, e.g. granted by hand on an existing installation) are
 * offered first; any other group can be named by its ID. A new admin group gets the operator as its first member; a new
 * managers group starts empty. An existing group is used as it is (members, type and status unchanged).
 *
 * On a re-run the stored group is offered first and chosen; confirming it writes nothing.
 *
 * Written at once: the admin group goes into the session (or straight into `access` when `access` holds a managers
 * group that still exists); the managers group writes `access` with both groups. Rights are granted only in step 7.
 * A group created by a failed try is reused by its name on the next one (never created twice).
 */
import { computed, onMounted, reactive, ref, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';
import { CtForbiddenError, CtHttpError } from 'ct-utils';
import { Banner, ChoiceCard, Field, StatusLine, isolate } from 'ct-extension-utils';
import { useServices } from '@/app/services';
import type { SetupContext } from '../facts';
import { groupInfo } from '../grants';
import { adminsGroupId, type SetupFacts } from '../plan';
import { categoryIds } from '../provision/categories';
import { ensureGroup, GroupWithoutRolesError, suggestGroups, writeAccess, type GroupOption } from '../provision/groups';
import { findCreated, type CreatedObject, type SetupSession } from '../session';

type Role = 'admins' | 'guestManagers';
const props = defineProps<{ role: Role; facts: SetupFacts; context: SetupContext; session: SetupSession; recheck: () => Promise<boolean> }>();
/** `admins`: step 3's group, kept in the session until `access` is written. */
const emit = defineEmits<{ created: [object: CreatedObject]; admins: [groupId: number]; done: [] }>();
const { t } = useI18n();
const { ct, store } = useServices();

const key = computed(() => (props.role === 'admins' ? 'admins' : 'managers'));
/** The admin group of step 3, which the managers group must not be. */
const adminsId = computed(() => (props.role === 'guestManagers' ? adminsGroupId(props.facts, props.session) : undefined));

const suggestions = shallowRef<GroupOption[]>([]);
const suggestionsFailed = ref(false);
const choice = reactive({
    /** `new`, `s:<id>` (a suggestion) or `other` (by ID). */
    value: 'new',
    name: t(`setup.group.${props.role === 'admins' ? 'admins' : 'managers'}.defaultName`),
    idText: '',
    found: null as { id: number; name: string } | 'missing' | 'failed' | 'bad' | null,
});

/** The group `access` holds for this role, while ChurchTools has it: a re-run shows it first, chosen. */
const storedId = computed(() => {
    const id = props.facts.access?.groups[props.role].groupId;
    return id !== undefined && id !== adminsId.value && props.facts.existingGroupIds.includes(id) ? id : undefined;
});
/** Until the stored group is shown nothing can be submitted (the page would offer to create a new one). */
const loadingStored = ref(storedId.value !== undefined);
const storedGroup = shallowRef<GroupOption | null>(null);

onMounted(async () => {
    const id = storedId.value;
    if (id !== undefined) {
        try {
            storedGroup.value = await groupInfo(ct, id);
        } catch {
            storedGroup.value = { id, name: `ID ${id}`, memberCount: null };
        }
        choice.value = `s:${id}`;
        loadingStored.value = false;
    }
    try {
        const ids = { catalog: await ct.permissionDefinitions(), categories: await categoryIds(ct, props.context.moduleId) };
        suggestions.value = (await suggestGroups(ct, ids, props.role)).filter((g) => g.id !== adminsId.value && g.id !== id);
        const first = suggestions.value[0];
        if (id === undefined && first && choice.value === 'new') choice.value = `s:${first.id}`;
    } catch {
        suggestionsFailed.value = true;
    }
});
const options = computed(() => [...(storedGroup.value ? [storedGroup.value] : []), ...suggestions.value]);
function optionHelp(g: GroupOption): string {
    const members = g.memberCount === null ? [] : [t('setup.group.members', { n: g.memberCount }, g.memberCount)];
    return [`ID ${g.id}`, ...members, ...(g.id === storedId.value ? [t('setup.group.current')] : [])].join(' · ');
}

async function lookup(): Promise<void> {
    const text = choice.idText.trim();
    choice.found = null;
    if (!/^\d+$/.test(text) || Number(text) < 1) {
        choice.found = 'bad';
        return;
    }
    try {
        const details = await ct.groupDetails(Number(text));
        if (choice.idText.trim() === text) choice.found = { id: details.id, name: details.name };
    } catch (e) {
        if (choice.idText.trim() !== text) return;
        choice.found = e instanceof CtForbiddenError || (e instanceof CtHttpError && e.status === 404) ? 'missing' : 'failed';
    }
}
const found = computed(() => (typeof choice.found === 'object' && choice.found !== null && String(choice.found.id) === choice.idText.trim() ? choice.found : null));
const lookupText = computed(() => {
    if (choice.found === 'bad') return t('setup.group.badId');
    if (choice.found === 'missing') return t('setup.group.notFound');
    if (choice.found === 'failed') return t('setup.group.lookupError');
    if (found.value && found.value.id === adminsId.value) return t('setup.group.sameAsAdmins');
    return '';
});

/** The existing group chosen, or `null` for a new one; `undefined` while nothing usable is chosen. */
const existingId = computed<number | null | undefined>(() => {
    if (choice.value === 'new') return null;
    if (choice.value === 'other') return found.value && found.value.id !== adminsId.value ? found.value.id : undefined;
    return Number(choice.value.slice(2));
});
const valid = computed(() => !loadingStored.value && (existingId.value === null ? choice.name.trim() !== '' : existingId.value !== undefined));
/** Another group than the stored one is chosen: that one keeps its rights (the wizard never revokes).
 *  "Gruppe ändern" would move them, but the access page opens only once the installation is set up. */
const previous = computed(() => (storedGroup.value && existingId.value !== storedGroup.value.id ? storedGroup.value : null));

const running = ref(false);
const error = ref<string | null>(null);

async function resolve(): Promise<number> {
    if (existingId.value !== null && existingId.value !== undefined) return (await ensureGroup(ct, { kind: 'existing', groupId: existingId.value }, [])).groupId;
    const name = choice.name.trim();
    const before = findCreated(props.session, 'group', name);
    if (before) return (await ensureGroup(ct, { kind: 'existing', groupId: before.id }, [])).groupId;
    const members = props.role === 'admins' ? [props.context.me.id] : [];
    return (await ensureGroup(ct, { kind: 'new', name }, members, (id) => emit('created', { type: 'group', name, id }))).groupId;
}

async function submit(): Promise<void> {
    if (!valid.value || running.value) return;
    running.value = true;
    error.value = null;
    try {
        if (!(await props.recheck())) return;
        const groupId = await resolve();
        if (props.role === 'admins') {
            const managers = props.facts.access?.groups.guestManagers.groupId;
            const stored = props.facts.access?.groups.admins.groupId;
            // `access` holds a managers group that still exists: only the admin group changes (or nothing does).
            if (groupId === stored && managers !== groupId) emit('admins', groupId);
            else if (managers !== undefined && managers !== groupId && props.facts.existingGroupIds.includes(managers)) {
                await writeAccess(store, { groups: { admins: { groupId }, guestManagers: { groupId: managers } } });
            } else emit('admins', groupId);
        } else {
            const admins = adminsId.value;
            if (admins === undefined) throw new Error('The admin group is not chosen yet');
            if (admins === groupId) throw new Error('The managers group must not be the admin group');
            const stored = props.facts.access?.groups;
            if (stored?.admins.groupId !== admins || stored.guestManagers.groupId !== groupId) {
                await writeAccess(store, { groups: { admins: { groupId: admins }, guestManagers: { groupId } } });
            }
        }
        emit('done');
    } catch (e) {
        if (e instanceof GroupWithoutRolesError) error.value = t('setup.group.noRoles');
        else if (e instanceof CtForbiddenError) error.value = t('setup.forbidden');
        else error.value = t('setup.failed');
    } finally {
        running.value = false;
    }
}
</script>

<template>
    <h3 class="rg-setup__heading">
        {{ t(`setup.group.${key}.heading`) }}
    </h3>
    <p>{{ t(`setup.group.${key}.intro`) }}</p>
    <div class="rg-setup__choices">
        <ChoiceCard
            v-model="choice.value"
            value="new"
            :name="`rg-setup-${role}`"
            :label="t('setup.group.new')"
            :help="t(`setup.group.${key}.newHelp`)"
            data-test="kind-new"
        />
        <Field
            v-if="choice.value === 'new'"
            :label="t('setup.group.name')"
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
        <template v-if="options.length > 0">
            <p class="rg-setup__suggested">
                {{ t('setup.group.suggested') }}
            </p>
            <ChoiceCard
                v-for="g in options"
                :key="g.id"
                v-model="choice.value"
                :value="`s:${g.id}`"
                :name="`rg-setup-${role}`"
                :label="g.name"
                :help="optionHelp(g)"
                :data-test="`suggestion-${g.id}`"
            />
        </template>
        <p
            v-if="suggestionsFailed"
            class="rg-setup__note"
        >
            {{ t('setup.group.suggestionsFailed') }}
        </p>
        <ChoiceCard
            v-model="choice.value"
            value="other"
            :name="`rg-setup-${role}`"
            :label="t('setup.group.other')"
            :help="t('setup.group.otherHelp')"
            data-test="kind-other"
        />
        <template v-if="choice.value === 'other'">
            <Field
                :label="t('setup.group.groupId')"
                :help="t('setup.group.groupIdHelp')"
                :error="lookupText || undefined"
            >
                <template #default="{ id, describedby, invalid }">
                    <div class="rg-setup__lookup">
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
                            {{ t('setup.group.lookup') }}
                        </button>
                    </div>
                </template>
            </Field>
            <p v-if="found && !lookupText">
                {{ t('setup.group.found', { name: found.name }) }}
            </p>
        </template>
    </div>
    <Banner
        v-if="previous"
        kind="info"
        data-test="previous-keeps"
    >
        <p>{{ t(facts.settings === 'ok' ? 'setup.group.previousKeeps' : 'setup.group.previousMayKeep', { name: isolate(previous.name) }) }}</p>
    </Banner>
    <StatusLine
        v-if="running"
        kind="loading"
        :text="t('setup.group.running')"
    />
    <Banner
        v-if="error"
        kind="error"
    >
        <p>{{ error }}</p>
    </Banner>
    <div class="ceu-form-actions">
        <button
            type="button"
            class="ceu-btn ceu-btn--primary"
            data-test="group-submit"
            :disabled="!valid || running"
            @click="submit"
        >
            {{ t('setup.next') }}
        </button>
    </div>
</template>

<style scoped>
.rg-setup__heading {
    margin: 0;
    font-size: var(--ceu-size);
    font-weight: var(--ceu-weight-strong);
}
.rg-setup__choices {
    display: flex;
    flex-direction: column;
    gap: var(--ceu-space-2);
}
.rg-setup__suggested,
.rg-setup__note {
    margin: var(--ceu-space-2) 0 0;
}
.rg-setup__note {
    color: var(--ceu-text-muted);
}
.rg-setup__lookup {
    display: flex;
    gap: var(--ceu-space-2);
}
</style>
