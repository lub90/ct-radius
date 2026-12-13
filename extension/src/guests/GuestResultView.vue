<script setup lang="ts">
/** After creating (`/guests/:id/done`): the credentials to hand over. The guest is read from the store, so a reload works. */
import { onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute, useRouter } from 'vue-router';
import { Banner, PageHeader } from 'ct-extension-utils';
import { useServices } from '@/app/services';
import { useAppStateHandle } from '@/app/useAppState';
import type { GuestUser } from '@/model/schemas';
import PrintShareBar from './PrintShareBar.vue';

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const services = useServices();
const app = useAppStateHandle();

const guest = ref<GuestUser | null>(null);
const error = ref<'load' | 'notFound' | null>(null);

onMounted(async () => {
    const id = Number(route.params.id);
    try {
        const entry = (await services.store.listGuests()).find((e) => e.valueId === id);
        if (entry?.guest) guest.value = entry.guest;
        else error.value = 'notFound';
    } catch {
        error.value = 'load';
    }
});
</script>

<template>
    <PageHeader
        icon="check"
        :title="t('guestResult.title')"
        :intro="t('guestResult.intro')"
    />

    <Banner
        v-if="error"
        kind="error"
    >
        {{ error === 'notFound' ? t('guestForm.notFound') : t('guestForm.loadError') }}
    </Banner>

    <template v-else-if="guest">
        <dl
            class="rg-creds"
            data-test="credentials"
        >
            <div>
                <dt>{{ t('guestResult.ssid') }}</dt>
                <dd data-test="ssid">
                    {{ app.settings.value?.guestSSID }}
                </dd>
            </div>
            <div>
                <dt>{{ t('guestResult.username') }}</dt>
                <dd data-test="username">
                    {{ guest.username }}
                </dd>
            </div>
            <div>
                <dt>{{ t('guestResult.password') }}</dt>
                <dd data-test="password">
                    {{ guest.password }}
                </dd>
            </div>
        </dl>

        <PrintShareBar :guest="guest" />

        <div class="ceu-form-actions">
            <button
                type="button"
                class="ceu-btn"
                @click="router.push('/guests')"
            >
                {{ t('guestResult.toList') }}
            </button>
        </div>
    </template>
</template>

<style scoped>
.rg-creds {
    display: grid;
    gap: var(--ceu-space-3);
    margin: var(--ceu-space-5) 0;
}
.rg-creds > div {
    padding: var(--ceu-space-4);
    border: 1px solid var(--ceu-divider);
    border-radius: var(--ceu-radius-lg);
    background: var(--ceu-surface);
}
.rg-creds dt {
    color: var(--ceu-text-muted);
    font-size: var(--ceu-size-sm);
}
.rg-creds dd {
    margin: var(--ceu-space-1) 0 0;
    font-family: monospace;
    font-size: 1.75rem;
    overflow-wrap: anywhere;
}
</style>
