<script setup lang="ts">
/** Settings page „Zettel & Teilen“: the network name and the texts of the slip and the shared text. */
import { useI18n } from 'vue-i18n';
import { Field } from 'ct-extension-utils';
import SettingsFormPage from './SettingsFormPage.vue';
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
        <Field
            :label="t('settings.slip.ssid')"
            :help="t('settings.slip.ssidHelp')"
            :error="errors.guestSSID"
        >
            <template #default="{ id, describedby, invalid }">
                <input
                    :id="id"
                    v-model="form.guestSSID"
                    type="text"
                    data-test="ssid"
                    :aria-describedby="describedby"
                    :aria-invalid="invalid"
                >
            </template>
        </Field>
        <Field
            :label="t('settings.slip.heading')"
            :help="t('settings.slip.headingHelp')"
        >
            <template #default="{ id, describedby }">
                <input
                    :id="id"
                    v-model="form.slip.heading"
                    type="text"
                    data-test="heading"
                    :aria-describedby="describedby"
                >
            </template>
        </Field>
        <Field :label="t('settings.slip.subline')">
            <template #default="{ id }">
                <input
                    :id="id"
                    v-model="form.slip.subline"
                    type="text"
                    data-test="subline"
                >
            </template>
        </Field>
        <Field
            :label="t('settings.slip.infoText')"
            :help="t('settings.slip.infoTextHelp')"
        >
            <template #default="{ id, describedby }">
                <textarea
                    :id="id"
                    v-model="form.slip.infoText"
                    rows="6"
                    data-test="infoText"
                    :aria-describedby="describedby"
                />
            </template>
        </Field>
    </SettingsFormPage>
</template>
