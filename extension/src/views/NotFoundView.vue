<script setup lang="ts">
/** Any path that isn't a page: says so and links back to the guests. */
import { useI18n } from 'vue-i18n';

const { t } = useI18n();
</script>

<template>
    <h1>{{ t('notFound.title') }}</h1>
    <p>
        <RouterLink
            to="/guests"
            class="ceu-link"
        >
            {{ t('notFound.back') }}
        </RouterLink>
    </p>
</template>
