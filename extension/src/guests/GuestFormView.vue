<script setup lang="ts">
/** Create (`/guests/new`) and edit (`/guests/:id/edit`) a guest, with permanent access (spec 8.2). */
import { computed, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute, useRouter } from 'vue-router';
import { Banner, Field, PageHeader, isolate } from 'ct-extension-utils';
import { useServices } from '@/app/services';
import { useAppStateHandle } from '@/app/useAppState';
import { GuestUserSchema, type GuestUser } from '@/model/schemas';
import {
    allowedSpecialChars,
    fromLocalInput,
    generatePassword,
    generateUsername,
    initialVlan,
    nextDay,
    passwordProblems,
    toLocalInput,
    toSavedGuest,
    usernameMessage,
    vlanField,
} from './guestRules';
import { saveGuest, type OpenedGuest, type SaveGuestResult } from './saveGuest';

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const services = useServices();
const app = useAppStateHandle();
const now = (): Date => (services.now ?? (() => new Date()))();

const editId = route.params.id === undefined ? null : Number(route.params.id);
const editing = editId !== null;

const settings = computed(() => app.settings.value);
const ready = ref(false);
const loadError = ref<'load' | 'notFound' | null>(null);
const saveFailed = ref(false);
const saving = ref(false);

const username = ref('');
const password = ref('');
const prefixed = ref(true); // an old entry without the prefix keeps its name as it is
const vlan = ref<number | null>(null);
const storedVlan = ref<number | null>(null);
const comment = ref('');
const permanent = ref(false);
const wasPermanent = ref(false);
const confirmed = ref(false);

// The inputs hold text; the stored Date is kept while the text is untouched (seconds survive an edit).
const fromText = ref('');
const toText = ref('');
const origFrom = ref<{ text: string; date: Date } | null>(null);
const origTo = ref<{ text: string; date: Date } | null>(null);

function parse(text: string, orig: { text: string; date: Date } | null): Date | null {
    if (orig && orig.text === text) return orig.date;
    const d = fromLocalInput(text);
    return Number.isNaN(d.getTime()) ? null : d;
}
const from = computed(() => parse(fromText.value, origFrom.value));
const to = computed(() => parse(toText.value, origTo.value));

/** What the guest was when the form read it; `saveGuest` compares with it. */
const opened = ref<OpenedGuest | null>(null);
/** Why the last save didn't go through because of somebody else's change (blocks saving until reloaded). */
type Conflict = Exclude<SaveGuestResult, { state: 'saved' | 'taken' }>;
const conflict = ref<Conflict | null>(null);
const conflictText = computed(() => {
    const c = conflict.value;
    if (c === null) return '';
    return t(`guestForm.${c.state}`, 'name' in c ? { name: isolate(c.name) } : {});
});

async function load(): Promise<void> {
    const s = settings.value;
    ready.value = false;
    loadError.value = null;
    saveFailed.value = false;
    conflict.value = null;
    if (!s) {
        loadError.value = 'load';
        return;
    }
    if (!editing) {
        const start = now();
        start.setSeconds(0, 0);
        fromText.value = toLocalInput(start);
        toText.value = toLocalInput(nextDay(start));
        username.value = generateUsername(s.usernameLength);
        password.value = generatePassword(s.passwordLength, allowedSpecialChars(s));
        vlan.value = initialVlan(s);
        ready.value = true;
        return;
    }
    try {
        const entry = (await services.store.listGuests()).find((e) => e.valueId === editId);
        if (!entry?.guest) {
            loadError.value = 'notFound';
            return;
        }
        opened.value = { valueId: entry.valueId, raw: entry.raw };
        const g = entry.guest;
        const prefix = s.usernamePrefix;
        prefixed.value = g.username.startsWith(prefix);
        username.value = prefixed.value ? g.username.slice(prefix.length) : g.username;
        password.value = g.password;
        vlan.value = g.assignedVlan ?? null;
        storedVlan.value = vlan.value;
        comment.value = g.comment ?? '';
        fromText.value = toLocalInput(g.valid.from);
        origFrom.value = { text: fromText.value, date: g.valid.from };
        toText.value = g.valid.to ? toLocalInput(g.valid.to) : '';
        origTo.value = g.valid.to ? { text: toText.value, date: g.valid.to } : null;
        wasPermanent.value = permanent.value = g.valid.to === null;
        confirmed.value = false;
        ready.value = true;
    } catch {
        loadError.value = 'load';
    }
}
onMounted(load);

const vlanState = computed(() => (settings.value ? vlanField(settings.value, storedVlan.value) : { visible: false, required: false }));
const specialChars = computed(() => (settings.value ? [...allowedSpecialChars(settings.value)].join(' ') : ''));
const problems = computed(() => (settings.value ? passwordProblems(password.value, settings.value) : []));

/** The other guest's username that the saved name clashed with (checked on save, cleared on typing). */
const takenBy = ref<string | null>(null);
watch(username, () => (takenBy.value = null));

/** The whole username as it is saved. */
const fullUsername = computed(() => ((prefixed.value ? (settings.value?.usernamePrefix ?? '') : '') + username.value).trim());
const usernameError = computed(() => {
    const min = settings.value?.usernameLength ?? 1;
    if (username.value.trim() === '') return t('guestForm.required');
    if (username.value.length < min) return t('guestForm.usernameShort', { n: min });
    const problem = usernameMessage(fullUsername.value, { space: t('guestForm.space'), invisible: t('username.invisible') });
    if (problem) return t(problem.key, problem.params);
    return takenBy.value === null ? '' : t('guestForm.usernameTaken', { name: takenBy.value });
});
const passwordError = computed(() => {
    const p = problems.value;
    const s = settings.value;
    if (password.value === '') return t('guestForm.required');
    if (!s) return '';
    const bad = p.find((x) => x.startsWith('invalid-chars:'));
    if (bad) {
        const chars = [...bad.slice('invalid-chars:'.length)].map((c) => (c === ' ' ? t('guestForm.space') : c)).join(' ');
        return t('guestForm.passwordChars', { chars, special: specialChars.value });
    }
    if (p.includes('too-short')) return t('guestForm.passwordShort', { n: s.passwordLength });
    if (p.includes('no-digit')) return t('guestForm.passwordDigit');
    if (p.includes('no-special')) return t('guestForm.passwordSpecial', { special: specialChars.value });
    return '';
});
/** A stored VLAN that the settings no longer offer: shown as its own option so the select doesn't jump to another. */
const disallowedVlan = computed(() => {
    const v = vlan.value;
    if (v === null || !settings.value) return null;
    return settings.value.allowedVlans.some((a) => a.id === v) ? null : v;
});
const vlanError = computed(() => (vlanState.value.required && vlan.value === null ? t('guestForm.required') : ''));
const fromError = computed(() => (from.value === null ? t('guestForm.required') : ''));
const toError = computed(() => {
    if (permanent.value) return '';
    if (to.value === null) return t('guestForm.required');
    return from.value !== null && to.value <= from.value ? t('guestForm.rangeError') : '';
});
const commentError = computed(() => (permanent.value && comment.value.trim() === '' ? t('guestForm.noteRequired') : ''));
/** Turning a fixed guest (or a new one) into a permanent one asks for the confirmation; an existing permanent one does not. */
const needsConfirm = computed(() => permanent.value && !wasPermanent.value);
const confirmError = computed(() => (needsConfirm.value && !confirmed.value ? t('guestForm.confirmRequired') : ''));

const valid = computed(
    () => !usernameError.value && !passwordError.value && !vlanError.value && !fromError.value && !toError.value
        && !commentError.value && !confirmError.value,
);

async function save(): Promise<void> {
    const s = settings.value;
    if (!s || !valid.value || from.value === null || saving.value || conflict.value !== null) return;
    saveFailed.value = false;
    saving.value = true;
    try {
        const record = toSavedGuest({
            username: fullUsername.value,
            password: password.value,
            valid: { from: from.value, to: permanent.value ? null : to.value },
            assignedVlan: vlan.value,
            comment: comment.value,
        });
        const guest: GuestUser = GuestUserSchema.parse(record);
        const result = await saveGuest(services.store, guest, opened.value);
        if (result.state === 'saved') await router.push(editing ? '/guests' : `/guests/${result.valueId}/done`);
        else if (result.state === 'taken') takenBy.value = result.name;
        else conflict.value = result;
    } catch {
        saveFailed.value = true;
    } finally {
        saving.value = false;
    }
}
</script>

<template>
    <PageHeader
        icon="people"
        :title="editing ? t('guestForm.titleEdit') : t('guestForm.titleNew')"
        :intro="editing ? t('guestForm.introEdit') : t('guestForm.introNew')"
    />

    <Banner
        v-if="loadError"
        kind="error"
    >
        {{ loadError === 'notFound' ? t('guestForm.notFound') : t('guestForm.loadError') }}
    </Banner>

    <form
        v-else-if="ready"
        class="rg-form"
        novalidate
        @submit.prevent="save"
    >
        <Field
            :label="t('guestForm.username')"
            :error="usernameError"
        >
            <template #default="{ id, describedby, invalid }">
                <div class="rg-prefixed">
                    <span
                        v-if="prefixed && settings"
                        class="rg-prefix"
                    >{{ settings.usernamePrefix }}</span>
                    <input
                        :id="id"
                        v-model="username"
                        type="text"
                        autocomplete="off"
                        :aria-describedby="describedby"
                        :aria-invalid="invalid"
                    >
                </div>
            </template>
        </Field>
        <Field
            :label="t('guestForm.password')"
            :error="passwordError"
        >
            <template #default="{ id, describedby, invalid }">
                <input
                    :id="id"
                    v-model="password"
                    type="text"
                    autocomplete="off"
                    :aria-describedby="describedby"
                    :aria-invalid="invalid"
                >
            </template>
        </Field>

        <div class="rg-two">
            <Field
                :label="t('guestForm.from')"
                :error="fromError"
            >
                <template #default="{ id, describedby, invalid }">
                    <input
                        :id="id"
                        v-model="fromText"
                        type="datetime-local"
                        data-test="from"
                        :aria-describedby="describedby"
                        :aria-invalid="invalid"
                    >
                </template>
            </Field>
            <Field
                :label="t('guestForm.to')"
                :error="toError"
            >
                <template #default="{ id, describedby, invalid }">
                    <input
                        v-if="!permanent"
                        :id="id"
                        v-model="toText"
                        type="datetime-local"
                        data-test="to"
                        :aria-describedby="describedby"
                        :aria-invalid="invalid"
                    >
                    <input
                        v-else
                        :id="id"
                        type="text"
                        data-test="to"
                        disabled
                        :value="t('guestForm.noEnd')"
                    >
                </template>
            </Field>
        </div>

        <div class="rg-check">
            <label>
                <input
                    v-model="permanent"
                    type="checkbox"
                    data-test="permanent"
                >
                <span>{{ t('guestForm.permanent') }}</span>
            </label>
            <p class="rg-muted">
                {{ t('guestForm.permanentHelp') }}
            </p>
            <p class="rg-muted">
                {{ t('guestForm.permanentVersion') }}
            </p>
        </div>

        <Banner
            v-if="permanent"
            kind="warning"
            :title="t('guestForm.warnTitle')"
        >
            <p class="rg-warn">
                {{ t('guestForm.warnText') }}
            </p>
            <label
                v-if="needsConfirm"
                class="rg-confirm"
            >
                <input
                    v-model="confirmed"
                    type="checkbox"
                    data-test="confirm"
                >
                <span>{{ t('guestForm.confirm') }}</span>
            </label>
        </Banner>

        <Field
            v-if="vlanState.visible && settings"
            :label="t('guestForm.vlan')"
            :error="vlanError"
        >
            <template #default="{ id, describedby, invalid }">
                <select
                    :id="id"
                    :value="vlan === null ? '' : String(vlan)"
                    :aria-describedby="describedby"
                    :aria-invalid="invalid"
                    @change="vlan = ($event.target as HTMLSelectElement).value === '' ? null : Number(($event.target as HTMLSelectElement).value)"
                >
                    <option
                        v-if="!vlanState.required"
                        value=""
                    >
                        {{ t('guestForm.vlanNone') }}
                    </option>
                    <option
                        v-if="disallowedVlan !== null"
                        :value="String(disallowedVlan)"
                    >
                        {{ t('guestForm.vlanNotAllowed', { id: disallowedVlan }) }}
                    </option>
                    <option
                        v-for="v in settings.allowedVlans"
                        :key="v.id"
                        :value="String(v.id)"
                    >
                        {{ v.name }} ({{ v.id }})
                    </option>
                </select>
            </template>
        </Field>

        <Field
            :label="permanent ? t('guestForm.noteRequiredLabel') : t('guestForm.note')"
            :error="commentError"
        >
            <template #default="{ id, describedby, invalid }">
                <textarea
                    :id="id"
                    v-model="comment"
                    rows="3"
                    :aria-describedby="describedby"
                    :aria-invalid="invalid"
                />
            </template>
        </Field>

        <Banner
            v-if="saveFailed"
            kind="error"
        >
            {{ t('guestForm.saveError') }}
        </Banner>

        <Banner
            v-if="conflict !== null"
            kind="error"
            data-test="conflict"
        >
            <p>{{ conflictText }}</p>
            <div
                v-if="conflict.state === 'changed' || conflict.state === 'deleted'"
                class="ceu-form-actions"
            >
                <button
                    type="button"
                    class="ceu-btn"
                    data-test="reload"
                    @click="load"
                >
                    {{ t('guestForm.reload') }}
                </button>
            </div>
        </Banner>

        <div class="ceu-form-actions">
            <button
                type="submit"
                class="ceu-btn ceu-btn--create"
                data-test="save"
                :disabled="!valid || saving || conflict !== null"
            >
                {{ editing ? t('guestForm.save') : t('guestForm.create') }}
            </button>
            <button
                type="button"
                class="ceu-btn"
                @click="router.push('/guests')"
            >
                {{ t('guestForm.cancel') }}
            </button>
        </div>
    </form>
</template>

<style scoped>
.rg-form {
    display: flex;
    flex-direction: column;
    gap: var(--ceu-space-4);
    margin-top: var(--ceu-space-5);
    max-width: 40rem;
}
.rg-two {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr));
    gap: var(--ceu-space-4);
}
.rg-prefixed {
    display: flex;
    align-items: center;
    gap: var(--ceu-space-2);
}
.rg-prefixed input {
    flex: 1;
    min-width: 0;
}
.rg-prefix {
    color: var(--ceu-text-muted);
    font-family: monospace;
}
.rg-check label,
.rg-confirm {
    display: flex;
    align-items: flex-start;
    gap: var(--ceu-space-2);
    font-weight: var(--ceu-weight-strong);
}
.rg-confirm {
    margin-top: var(--ceu-space-3);
    font-weight: normal;
}
.rg-check p,
.rg-warn {
    margin: var(--ceu-space-1) 0 0;
}
.rg-muted {
    color: var(--ceu-text-muted);
    font-size: var(--ceu-size-sm);
}
</style>
