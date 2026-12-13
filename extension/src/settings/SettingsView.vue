<script setup lang="ts">
/** Overview of the admin settings: a card per page. */
import { useI18n } from 'vue-i18n';
import { LinkCard, PageHeader } from 'ct-extension-utils';
import { useAppStateHandle } from '@/app/useAppState';

const { t } = useI18n();
const app = useAppStateHandle();
</script>

<template>
    <PageHeader
        icon="settings"
        :title="t('settings.title')"
        :intro="t('settings.intro')"
    />
    <div class="rg-cards">
        <LinkCard
            to="/settings/guests"
            icon="people"
            :title="t('settings.cards.guests.title')"
            :text="t('settings.cards.guests.text')"
        />
        <LinkCard
            to="/settings/vlans"
            icon="server"
            :title="t('settings.cards.vlans.title')"
            :text="t('settings.cards.vlans.text')"
        />
        <LinkCard
            to="/settings/slip"
            icon="text"
            :title="t('settings.cards.slip.title')"
            :text="t('settings.cards.slip.text')"
        />
        <LinkCard
            to="/settings/access"
            icon="shield"
            :title="t('settings.cards.access.title')"
            :text="t('settings.cards.access.text')"
        />
        <LinkCard
            v-if="app.operator.value"
            to="/settings/setup"
            icon="wrench"
            :title="t('settings.cards.setup.title')"
            :text="t('settings.cards.setup.text')"
        />
    </div>
</template>

<style scoped>
.rg-cards {
    display: flex;
    flex-direction: column;
    gap: var(--ceu-space-3);
    margin-top: var(--ceu-space-5);
    max-width: 40rem;
}
</style>
