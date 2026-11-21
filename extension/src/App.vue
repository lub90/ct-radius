<script setup lang="ts">
/** The frame by role: navigation by app state, the page or a state page, and the one global `ConfirmDialog`. */
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute, useRouter } from 'vue-router';
import { ConfirmDialog, PageFrame } from 'ct-extension-utils';
import { navFor, routeView } from '@/app/app-state';
import { useServices } from '@/app/services';
import { createAppState, provideAppState } from '@/app/useAppState';
import StateView from '@/views/StateView.vue';

const { t } = useI18n();
const router = useRouter();
const route = useRoute();
const { ct, store } = useServices();

const app = createAppState(ct, store);
provideAppState(app);
void app.start();

const ITEMS = {
    '/guests': { label: 'nav.guests', icon: 'people' },
    '/settings': { label: 'nav.settings', icon: 'settings' },
    '/about': { label: 'nav.about', icon: 'info' },
} as const;

const nav = computed(() =>
    navFor(app.state.value).map((to) => {
        const item = ITEMS[to as keyof typeof ITEMS];
        return { to, label: t(item.label), icon: item.icon, ...(to === '/about' ? { bottom: true } : {}) };
    }),
);
const current = computed(() => nav.value.find((n) => route.path === n.to || route.path.startsWith(`${n.to}/`))?.to ?? '');
const view = computed(() => routeView(app.state.value, route.path, route.meta.requires, app.operator.value));

/** In `setup-needed` the operator gets the setup page whatever the path. */
const setupPage = computed(() => router.resolve('/settings/setup').matched[0]?.components?.default);
const showSetup = computed(() => app.state.value === 'setup-needed' && view.value === 'page');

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
        <component
            :is="setupPage"
            v-if="showSetup && setupPage"
        />
        <RouterView v-else-if="view === 'page'" />
        <StateView
            v-else
            :state="view === 'missing-rights' ? 'missing-rights' : app.state.value"
        />
    </PageFrame>
    <Teleport to="body">
        <div class="ceu">
            <ConfirmDialog />
        </div>
    </Teleport>
</template>
