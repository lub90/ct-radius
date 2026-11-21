<script setup lang="ts">
/** Settings page „Gäste“: user name prefix and lengths, password length and special characters. */
import { useI18n } from 'vue-i18n';
import { Field } from 'ct-extension-utils';
import SettingsFormPage from './SettingsFormPage.vue';
import { useSettingsForm } from './useSettingsForm';

const { t } = useI18n();
const sf = useSettingsForm(['usernamePrefix', 'usernameLength', 'passwordLength', 'specialChars']);
const { form, errors } = sf;
</script>

<template>
    <SettingsFormPage
        icon="people"
        :title="t('settings.guests.title')"
        :intro="t('settings.guests.intro')"
        :form="sf"
    >
        <Field
            :label="t('settings.guests.prefix')"
            :help="t('settings.guests.prefixHelp')"
            :error="errors.usernamePrefix"
        >
            <template #default="{ id, describedby, invalid }">
                <input
                    :id="id"
                    v-model="form.usernamePrefix"
                    type="text"
                    data-test="prefix"
                    :aria-describedby="describedby"
                    :aria-invalid="invalid"
                >
            </template>
        </Field>
        <Field
            :label="t('settings.guests.usernameLength')"
            :help="t('settings.guests.usernameLengthHelp')"
            :error="errors.usernameLength"
        >
            <template #default="{ id, describedby, invalid }">
                <input
                    :id="id"
                    v-model.number="form.usernameLength"
                    type="number"
                    min="1"
                    data-test="usernameLength"
                    :aria-describedby="describedby"
                    :aria-invalid="invalid"
                >
            </template>
        </Field>
        <Field
            :label="t('settings.guests.passwordLength')"
            :help="t('settings.guests.passwordLengthHelp')"
            :error="errors.passwordLength"
        >
            <template #default="{ id, describedby, invalid }">
                <input
                    :id="id"
                    v-model.number="form.passwordLength"
                    type="number"
                    min="1"
                    data-test="passwordLength"
                    :aria-describedby="describedby"
                    :aria-invalid="invalid"
                >
            </template>
        </Field>
        <Field
            :label="t('settings.guests.specialChars')"
            :help="t('settings.guests.specialCharsHelp')"
        >
            <template #default="{ id, describedby }">
                <input
                    :id="id"
                    v-model="form.specialChars"
                    type="text"
                    data-test="specialChars"
                    :aria-describedby="describedby"
                >
            </template>
        </Field>
    </SettingsFormPage>
</template>
