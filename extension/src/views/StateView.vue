<script setup lang="ts">
/** The non-page states: loading, anonymous, ChurchTools error, no access, newer schema, duplicates, waiting text. */
import { useI18n } from 'vue-i18n';
import { Banner, StatusLine } from 'ct-extension-utils';
import type { AppState } from '@/app/app-state';

defineProps<{ state: AppState | 'missing-rights' }>();
const { t } = useI18n();
</script>

<template>
    <StatusLine
        v-if="state === 'loading'"
        kind="loading"
        :text="t('state.loading')"
    />
    <Banner
        v-else-if="state === 'anonymous'"
        kind="warning"
    >
        <p>{{ t('state.anonymous') }}</p>
    </Banner>
    <Banner
        v-else-if="state === 'ct-error'"
        kind="error"
    >
        <p>{{ t('state.ctError') }}</p>
    </Banner>
    <Banner
        v-else-if="state === 'no-access'"
        kind="warning"
    >
        <p>{{ t('state.noAccess') }}</p>
    </Banner>
    <Banner
        v-else-if="state === 'newer-schema'"
        kind="warning"
    >
        <p>{{ t('state.newerSchema') }}</p>
    </Banner>
    <Banner
        v-else-if="state === 'duplicates'"
        kind="error"
    >
        <p>{{ t('state.duplicates') }}</p>
    </Banner>
    <Banner
        v-else-if="state === 'setup-needed'"
        kind="info"
    >
        <p>{{ t('state.setupWaiting') }}</p>
    </Banner>
    <Banner
        v-else-if="state === 'missing-rights'"
        kind="warning"
    >
        <p>{{ t('state.missingRights') }}</p>
    </Banner>
</template>
