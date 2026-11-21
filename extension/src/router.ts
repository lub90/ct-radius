import { createRouter, createWebHistory, type RouteRecordRaw, type RouterHistory } from 'vue-router';
import type { RouteRequirement } from './app/app-state';
import { BASE_PATH } from './config';
import AboutView from './views/AboutView.vue';
import GuestListView from './guests/GuestListView.vue';
import NotFoundView from './views/NotFoundView.vue';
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
    { path: '/guests/new', component: PlaceholderView },
    { path: '/guests/:id/edit', component: PlaceholderView },
    { path: '/guests/:id/done', component: PlaceholderView },
    { path: '/settings', component: PlaceholderView, meta: admin },
    { path: '/settings/guests', component: PlaceholderView, meta: admin },
    { path: '/settings/vlans', component: PlaceholderView, meta: admin },
    { path: '/settings/slip', component: PlaceholderView, meta: admin },
    { path: '/settings/access', component: PlaceholderView, meta: admin },
    { path: '/settings/setup', component: PlaceholderView, meta: { requires: 'operator' } },
    { path: '/about', component: AboutView },
    { path: '/:pathMatch(.*)*', component: NotFoundView },
];

export function createAppRouter(history: RouterHistory = createWebHistory(BASE_PATH)) {
    return createRouter({ history, routes });
}
