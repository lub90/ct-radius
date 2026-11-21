import { createRouter, createWebHistory, type RouteRecordRaw, type RouterHistory } from 'vue-router';
import { BASE_PATH } from './config';
import AboutView from './views/AboutView.vue';
import NotFoundView from './views/NotFoundView.vue';

export const routes: RouteRecordRaw[] = [
    { path: '/', redirect: '/guests' },
    { path: '/about', component: AboutView },
    { path: '/:pathMatch(.*)*', component: NotFoundView },
];

export function createAppRouter(history: RouterHistory = createWebHistory(BASE_PATH)) {
    return createRouter({ history, routes });
}
