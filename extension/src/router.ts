import { createRouter, createWebHistory, type RouteRecordRaw, type RouterHistory } from 'vue-router';
import type { RouteRequirement } from './app/app-state';
import { BASE_PATH } from './config';
import AboutView from './views/AboutView.vue';
import AccessView from './settings/AccessView.vue';
import GuestFormView from './guests/GuestFormView.vue';
import GuestListView from './guests/GuestListView.vue';
import GuestResultView from './guests/GuestResultView.vue';
import NotFoundView from './views/NotFoundView.vue';
import GuestSettingsView from './settings/GuestSettingsView.vue';
import SettingsView from './settings/SettingsView.vue';
import SlipSettingsView from './settings/SlipSettingsView.vue';
import VlanSettingsView from './settings/VlanSettingsView.vue';
import PlaceholderView from './views/PlaceholderView.vue';

declare module 'vue-router' {
    interface RouteMeta {
        requires?: RouteRequirement;
    }
}

// Pages of later tasks point to the placeholder until they replace it.
const admin = { requires: 'admin' } as const;
export const routes: RouteRecordRaw[] = [
    { path: '/', redirect: '/guests' },
    { path: '/guests', component: GuestListView },
    { path: '/guests/new', component: GuestFormView },
    { path: '/guests/:id/edit', component: GuestFormView },
    { path: '/guests/:id/done', component: GuestResultView },
    { path: '/settings', component: SettingsView, meta: admin },
    { path: '/settings/guests', component: GuestSettingsView, meta: admin },
    { path: '/settings/vlans', component: VlanSettingsView, meta: admin },
    { path: '/settings/slip', component: SlipSettingsView, meta: admin },
    { path: '/settings/access', component: AccessView, meta: admin },
    { path: '/settings/setup', component: PlaceholderView, meta: { requires: 'operator' } },
    { path: '/about', component: AboutView },
    { path: '/:pathMatch(.*)*', component: NotFoundView },
];

export function createAppRouter(history: RouterHistory = createWebHistory(BASE_PATH)) {
    return createRouter({ history, routes });
}
