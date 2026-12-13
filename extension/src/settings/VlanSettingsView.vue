<script setup lang="ts">
/** Settings page „VLANs“: the list of allowed VLANs, the default and whether the guest form requires one. */
import { useI18n } from 'vue-i18n';
import SettingsFormPage from './SettingsFormPage.vue';
import VlanFields from './fields/VlanFields.vue';
import { useSettingsForm } from './useSettingsForm';

const { t } = useI18n();
const sf = useSettingsForm(['allowedVlans', 'defaultVlan', 'vlanRequired']);
const { form, errors } = sf;
</script>

<template>
    <SettingsFormPage
        icon="server"
        :title="t('settings.vlans.title')"
        :intro="t('settings.vlans.intro')"
        :form="sf"
    >
        <VlanFields
            :form="form"
            :errors="errors"
        />
    </SettingsFormPage>
</template>
