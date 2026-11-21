<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { APP_VERSION } from '../config';
import { PageHeader } from 'ct-extension-utils';

const { t } = useI18n();
</script>

<template>
    <PageHeader
        icon="info"
        :title="t('nav.about')"
        :intro="t('about.intro')"
    />
    <ul>
        <li>{{ t('about.extensionVersion', { version: APP_VERSION }) }}</li>
    </ul>
</template>
