/**
 * The systems the app talks to, injected so that tests can replace them. `main.ts` provides the real ones; app tests
 * mount with fakes. Adapted from ct-pass-store extension/src/app/services.ts.
 */
import { inject, provide, type App, type InjectionKey } from 'vue';
import { ChurchToolsKv, createCtApi, type CtApi } from 'ct-utils';
import { EXTENSION_KEY } from '../config';
import type { Language } from '../i18n';
import type { ShareEnv } from '../guests/share';
import { RadiusStore } from '../store/repository';
import { createBrowserClient } from './safeClient';

export interface Services {
    /** ChurchTools: `createCtApi(client, EXTENSION_KEY)`. */
    ct: CtApi;
    store: RadiusStore;
    language: Language;
    /** Default `() => new Date()`. */
    now?: () => Date;
    /** The ChurchTools base URL for links „In ChurchTools öffnen“. */
    ctBaseUrl?: string;
    /** Share menu and clipboard; the default uses `navigator.share` / `navigator.clipboard` where present. */
    share?: ShareEnv;
    /** Default `window.print`. */
    print?: () => void;
}

export const SERVICES_KEY: InjectionKey<Services> = Symbol('services');

/** Inside a component's setup, or for the whole app when `app` is given (`main.ts`). */
export function provideServices(services: Services, app?: App): void {
    if (app) app.provide(SERVICES_KEY, services);
    else provide(SERVICES_KEY, services);
}

export function useServices(): Services {
    const services = inject(SERVICES_KEY, null);
    if (!services) throw new Error('No services provided');
    return services;
}

/** Share menu and clipboard of this browser, where present. */
export function browserShareEnv(): ShareEnv {
    const nav = typeof navigator === 'undefined' ? undefined : navigator;
    const shareEnv: ShareEnv = {};
    if (nav && typeof nav.share === 'function') shareEnv.share = (d) => nav.share(d);
    if (nav?.clipboard && typeof nav.clipboard.writeText === 'function') shareEnv.writeText = (t) => nav.clipboard.writeText(t);
    return shareEnv;
}

/** The real systems: ChurchTools of the page. */
export function createServices(language: Language): Services {
    const ct = createCtApi(createBrowserClient(), EXTENSION_KEY);
    return { ct, store: new RadiusStore(new ChurchToolsKv(ct, EXTENSION_KEY)), language, share: browserShareEnv() };
}
