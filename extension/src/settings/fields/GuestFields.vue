<script setup lang="ts">
/** The fields of „Gäste“ (user name prefix and length, password length, special characters); settings page and wizard. */
import { useI18n } from 'vue-i18n';
import { Field } from 'ct-extension-utils';
import type { Settings } from '@/model/schemas';

const form = defineModel<Pick<Settings, 'usernamePrefix' | 'usernameLength' | 'passwordLength' | 'specialChars'>>('form', { required: true });
defineProps<{ errors: Record<string, string> }>();
const { t } = useI18n();
</script>

<template>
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
</template>
