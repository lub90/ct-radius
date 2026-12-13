<script setup lang="ts">
/** The fields of „Zettel & Teilen“ (network name, slip texts); settings page and wizard. */
import { useI18n } from 'vue-i18n';
import { Field } from 'ct-extension-utils';
import type { Settings } from '@/model/schemas';

const form = defineModel<Pick<Settings, 'guestSSID' | 'slip'>>('form', { required: true });
defineProps<{ errors: Record<string, string> }>();
const { t } = useI18n();
</script>

<template>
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
</template>
