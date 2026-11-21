<script setup lang="ts">
/** Settings page „Zettel & Teilen“: the network name and the texts of the slip and the shared text. */
import { useI18n } from 'vue-i18n';
import SettingsFormPage from './SettingsFormPage.vue';
import SlipFields from './fields/SlipFields.vue';
import { useSettingsForm } from './useSettingsForm';

const { t } = useI18n();
const sf = useSettingsForm(['guestSSID', 'slip']);
const { form, errors } = sf;
</script>

<template>
    <SettingsFormPage
        icon="text"
        :title="t('settings.slip.title')"
        :intro="t('settings.slip.intro')"
        :form="sf"
    >
        <SlipFields
            :form="form"
            :errors="errors"
        />
    </SettingsFormPage>
</template>
