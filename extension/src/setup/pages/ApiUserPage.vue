<script setup lang="ts">
/**
 * Step 5 „ct-radius-API-Nutzer“ (spec 8.5): the existing person whose token the ct-radius server uses, picked with the
 * person search (`ct.searchPersons`) and stored in `access.apiUser` at once. The person is never created or changed;
 * its read rights (R0, R1) are granted in step 7.
 */
import { ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { CtForbiddenError } from 'ct-utils';
import { Banner, PersonPicker, StatusLine, type PersonOption } from 'ct-extension-utils';
import { useServices } from '@/app/services';
import { saveApiUser } from '../provision/api-user';

const props = defineProps<{ recheck: () => Promise<boolean> }>();
const emit = defineEmits<{ done: [] }>();
const { t } = useI18n();
const { ct, store } = useServices();

const selected = ref<PersonOption | null>(null);
const running = ref(false);
const error = ref<string | null>(null);
const search = (query: string): Promise<PersonOption[]> => ct.searchPersons(query);

async function submit(): Promise<void> {
    const person = selected.value;
    if (!person || running.value) return;
    running.value = true;
    error.value = null;
    try {
        if (!(await props.recheck())) return;
        await saveApiUser(store, person.id);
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
