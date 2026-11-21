<script setup lang="ts">
/** Stands in for pages that later tasks build; they replace the route's component. */
import { useI18n } from 'vue-i18n';

const { t } = useI18n();
</script>

<template>
    <p>{{ t('placeholder.text') }}</p>
</template>
