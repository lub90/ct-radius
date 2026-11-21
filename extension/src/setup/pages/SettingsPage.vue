<script setup lang="ts">
/**
 * Step 6 „Gäste & VLANs & Zettel“ (spec 8.5): the settings, prefilled from the stored value (a legacy value of an
 * existing installation, or the current one on a re-run), else default values. Same fields and rules as the settings
 * pages (`settings/fields/*`, `settingsErrors`). Nothing is written here: the values go to the session with the
 * revision they were loaded at, and step 7 writes them with `schema`, last, only if nobody changed them meanwhile.
 */
import { computed, onMounted, reactive, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Banner, StatusLine } from 'ct-extension-utils';
import { useServices } from '@/app/services';
import GuestFields from '@/settings/fields/GuestFields.vue';
import SlipFields from '@/settings/fields/SlipFields.vue';
import VlanFields from '@/settings/fields/VlanFields.vue';
import { normalizeSettings, settingsErrors } from '@/settings/useSettingsForm';
import type { Settings } from '@/model/schemas';
import type { SettingsDraft, SettingsInput } from '../session';

const emit = defineEmits<{ done: [draft: SettingsDraft] }>();
const { t } = useI18n();
const { store } = useServices();

/** For a new installation (the network name has to be typed in). */
const DEFAULTS: SettingsInput = {
    allowedVlans: [],
    defaultVlan: 0,
    vlanRequired: false,
    passwordLength: 12,
    usernameLength: 5,
    usernamePrefix: 'gast-',
    guestSSID: '',
    slip: {},
};
const FIELDS: (keyof Settings)[] = ['usernamePrefix', 'usernameLength', 'passwordLength', 'specialChars', 'allowedVlans', 'defaultVlan', 'vlanRequired', 'guestSSID', 'slip'];
const copy = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

function withoutMeta(value: Settings): SettingsInput {
    const { schema: _schema, revision: _revision, ...rest } = value;
    void _schema;
    void _revision;
    return rest;
}

const form = reactive<SettingsInput>(copy(DEFAULTS));
const ready = ref(false);
/** The base for step 7: the loaded revision of an `ok` value, else `null`. */
let expected: number | null = null;
const source = ref<'stored' | 'invalid' | 'defaults'>('defaults');

onMounted(async () => {
    try {
        const read = await store.readSettings();
        if (read.state === 'legacy' || read.state === 'ok') {
            Object.assign(form, copy(read.state === 'ok' ? withoutMeta(read.value) : { ...read.value, slip: {} }));
            if (read.state === 'ok') expected = read.value.revision;
            source.value = 'stored';
        } else if (read.state === 'invalid') source.value = 'invalid';
    } catch {
        source.value = 'invalid';
    }
    form.slip = { ...form.slip };
    ready.value = true;
});

const errors = computed(() => settingsErrors(form, FIELDS, t));
const valid = computed(() => Object.keys(errors.value).length === 0);

function submit(): void {
    if (!valid.value) return;
    emit('done', { values: normalizeSettings(copy(form)), expected });
}
</script>

<template>
    <p>{{ t('setup.settings.intro') }}</p>
    <StatusLine
        v-if="!ready"
        kind="loading"
        :text="t('setup.loading')"
    />
    <form
        v-else
        class="rg-setup__settings"
        novalidate
        @submit.prevent="submit"
    >
        <Banner
            v-if="source !== 'defaults'"
            :kind="source === 'stored' ? 'info' : 'warning'"
        >
            {{ source === 'stored' ? t('setup.settings.prefilled') : t('setup.settings.invalid') }}
        </Banner>
        <fieldset>
            <legend>{{ t('setup.settings.guests') }}</legend>
            <GuestFields
                :form="form"
                :errors="errors"
            />
        </fieldset>
        <fieldset>
            <legend>{{ t('setup.settings.vlans') }}</legend>
            <VlanFields
                :form="form"
                :errors="errors"
            />
        </fieldset>
        <fieldset>
            <legend>{{ t('setup.settings.slip') }}</legend>
            <SlipFields
                :form="form"
                :errors="errors"
            />
        </fieldset>
        <div class="ceu-form-actions">
            <button
                type="submit"
                class="ceu-btn ceu-btn--primary"
                data-test="settings-submit"
                :disabled="!valid"
            >
                {{ t('setup.next') }}
            </button>
        </div>
    </form>
</template>

<style scoped>
.rg-setup__settings {
    display: flex;
    flex-direction: column;
    gap: var(--ceu-space-4);
    max-width: 40rem;
}
.rg-setup__settings fieldset {
    display: flex;
    flex-direction: column;
    gap: var(--ceu-space-3);
    margin: 0;
    padding: 0;
    border: 0;
}
.rg-setup__settings legend {
    margin-bottom: var(--ceu-space-2);
    font-weight: var(--ceu-weight-strong);
}
</style>
