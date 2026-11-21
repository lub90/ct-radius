<script setup lang="ts">
/** The frame with the navigation and the one global `ConfirmDialog`. Nav items are static until Task 6. */
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute, useRouter } from 'vue-router';
import { ConfirmDialog, PageFrame } from 'ct-extension-utils';

const { t } = useI18n();
const router = useRouter();
const route = useRoute();

const nav = computed(() => [
    { to: '/guests', label: t('nav.guests'), icon: 'people' as const },
    { to: '/settings', label: t('nav.settings'), icon: 'settings' as const },
    { to: '/about', label: t('nav.about'), icon: 'info' as const, bottom: true },
]);
const current = computed(() => nav.value.find((n) => route.path === n.to || route.path.startsWith(`${n.to}/`))?.to ?? '');

function navigate(to: string): void {
    void router.push(to);
}
</script>

<template>
    <PageFrame
        mode="sidebar"
        :nav="nav"
        :nav-label="t('nav.label')"
        :current="current"
        @navigate="navigate"
    >
        <RouterView />
    </PageFrame>
    <Teleport to="body">
        <div class="ceu">
            <ConfirmDialog />
        </div>
    </Teleport>
</template>
