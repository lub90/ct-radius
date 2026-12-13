<script setup lang="ts">
/** Settings page „Gäste“: user name prefix and lengths, password length and special characters. */
import { useI18n } from 'vue-i18n';
import SettingsFormPage from './SettingsFormPage.vue';
import GuestFields from './fields/GuestFields.vue';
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
        <GuestFields
            :form="form"
            :errors="errors"
        />
    </SettingsFormPage>
</template>
