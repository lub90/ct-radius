<script setup lang="ts">
/**
 * Step 5 „ct-radius-API-Nutzer“ (spec 8.5): the existing person whose token the ct-radius server uses, picked with the
 * person search (`ct.searchPersons`) and stored in `access.apiUser` at once; a re-run starts with the stored one. The person is never created or changed;
 * its read rights (R0, R1) are granted in step 7.
 */
import { computed, onMounted, ref, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';
import { CtForbiddenError } from 'ct-utils';
import { Banner, PersonPicker, StatusLine, isolate, type PersonOption } from 'ct-extension-utils';
import { useServices } from '@/app/services';
import { personName } from '../grants';
import type { SetupFacts } from '../plan';
import { saveApiUser } from '../provision/api-user';

const props = defineProps<{ facts: SetupFacts; recheck: () => Promise<boolean> }>();
const emit = defineEmits<{ done: [] }>();
const { t } = useI18n();
const { ct, store } = useServices();

const selected = ref<PersonOption | null>(null);
/** The stored person; when another one is picked, it keeps its rights (the wizard never revokes). */
const stored = shallowRef<PersonOption | null>(null);
const previous = computed(() => (stored.value && selected.value && selected.value.id !== stored.value.id ? stored.value : null));
const running = ref(false);
const error = ref<string | null>(null);

/** A re-run starts with the stored person. */
onMounted(async () => {
    const id = props.facts.apiUserExists ? props.facts.access?.apiUser?.personId : undefined;
    if (id === undefined) return;
    let name = '';
    try {
        name = await personName(ct, id);
    } catch {
        // shown by ID; step 7 reads the name again before anything is granted
    }
    stored.value = { id, name: name || `ID ${id}` };
    selected.value ??= stored.value;
});
const search = (query: string): Promise<PersonOption[]> => ct.searchPersons(query);

async function submit(): Promise<void> {
    const person = selected.value;
    if (!person || running.value) return;
    running.value = true;
    error.value = null;
    try {
        if (!(await props.recheck())) return;
        if (person.id !== props.facts.access?.apiUser?.personId) await saveApiUser(store, person.id);
        emit('done');
    } catch (e) {
        error.value = e instanceof CtForbiddenError ? t('setup.forbidden') : t('setup.failed');
    } finally {
        running.value = false;
    }
}
</script>

<template>
    <p>{{ t('setup.apiUser.intro') }}</p>
    <PersonPicker
        v-model:selected="selected"
        :search="search"
        :label="t('setup.apiUser.label')"
        :placeholder="t('setup.apiUser.placeholder')"
        :empty-text="t('setup.apiUser.empty')"
        :error-text="t('setup.apiUser.searchFailed')"
    />
    <Banner
        v-if="previous"
        kind="warning"
        data-test="previous-keeps"
    >
        <p>{{ t('setup.apiUser.previousKeeps', { name: isolate(previous.name) }) }}</p>
    </Banner>
    <StatusLine
        v-if="running"
        kind="loading"
        :text="t('setup.apiUser.running')"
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
            data-test="api-user-submit"
            :disabled="!selected || running"
            @click="submit"
        >
            {{ t('setup.next') }}
        </button>
    </div>
</template>
