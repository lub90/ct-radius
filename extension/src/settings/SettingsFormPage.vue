<script setup lang="ts">
/** Frame of a settings form page: back link, header, the form (slot) and the actions with the saving messages. */
import { useI18n } from 'vue-i18n';
import { Banner, PageHeader, type IconName } from 'ct-extension-utils';
import type { SettingsForm } from './useSettingsForm';

defineProps<{
    icon: IconName;
    title: string;
    intro: string;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the frame doesn't touch the fields
    form: SettingsForm<any>;
}>();

const { t } = useI18n();
</script>

<template>
    <p>
        <RouterLink
            to="/settings"
            class="ceu-link"
        >
            {{ t('settings.back') }}
        </RouterLink>
    </p>
    <PageHeader
        :icon="icon"
        :title="title"
        :intro="intro"
    />
    <Banner
        v-if="form.loadError.value"
        kind="error"
    >
        {{ t('settings.loadError') }}
    </Banner>
    <form
        v-else-if="form.ready.value"
        class="rg-settings-form"
        novalidate
        @submit.prevent="form.save()"
    >
        <slot />
        <Banner
            v-if="form.conflict.value"
            kind="warning"
            data-test="conflict"
        >
            {{ t('settings.conflict') }}
        </Banner>
        <Banner
            v-if="form.saveError.value"
            kind="error"
        >
            {{ t('settings.saveError') }}
        </Banner>
        <div class="ceu-form-actions">
            <button
                type="submit"
                class="ceu-btn ceu-btn--create"
                data-test="save"
                :disabled="!form.valid.value || form.saving.value"
            >
                {{ t('settings.save') }}
            </button>
            <span
                v-if="form.saved.value"
                role="status"
                data-test="saved"
            >{{ t('settings.saved') }}</span>
        </div>
    </form>
    <p v-else>
        {{ t('state.loading') }}
    </p>
</template>

<style scoped>
.rg-settings-form {
    display: flex;
    flex-direction: column;
    gap: var(--ceu-space-4);
    margin-top: var(--ceu-space-5);
    max-width: 40rem;
}
</style>
