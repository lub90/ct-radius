// Adapted from ct-pass-store extension/src/app/useAppState.ts (without backend, OAuth and key rows)
import { computed, inject, provide, ref, type ComputedRef, type InjectionKey, type Ref } from 'vue';
import { CtForbiddenError, NotAuthenticatedError, type CtApi, type Permissions } from 'ct-utils';
import { EXTENSION_KEY } from '@/config';
import type { Settings } from '@/model/schemas';
import { isOperator } from '@/setup/provision/operator';
import { roleOf, type Role } from '@/setup/role';
import type { Read, RadiusStore } from '@/store/repository';
import { appState, type AppState } from './app-state';

/** The ChurchTools IDs of the module's categories; `null` for one that doesn't exist (yet). */
export interface CategoryIds {
    settings: number | null;
    access: number | null;
    guests: number | null;
}

export interface AppStateHandle {
    state: ComputedRef<AppState>;
    role: Ref<Role>;
    operator: Ref<boolean>;
    /** The settings read at startup (`ok` only), for the pages. */
    settings: Ref<Settings | null>;
    categoryIds: Ref<CategoryIds>;
    /** Forgets the cached start and reads everything again (after the wizard or after saving settings). */
    reload(): Promise<void>;
    /** The ChurchTools failure, for the state page. */
    error: Ref<unknown>;
    start(): Promise<void>;
}

/** Super admins only: one origins call, saved for everyone who can't be an operator; a refusal means "no operator". */
async function loadOperator(ct: CtApi, me: number, permissions: Permissions): Promise<boolean> {
    if (permissions['create custom category'] !== true) return false;
    try {
        return isOperator(permissions, await ct.permissionOrigins(me));
    } catch (error) {
        if (error instanceof CtForbiddenError) return false;
        throw error;
    }
}

type SettingsState = Read<Settings>['state'];

export function createAppState(ct: CtApi, store: Pick<RadiusStore, 'readSettings' | 'readAccess'>): AppStateHandle {
    const loading = ref(true);
    const anonymous = ref(false);
    const error = ref<unknown>(null);
    const ctFailed = ref(false);
    const settings = ref<SettingsState | null>(null);
    const role = ref<Role>('none');
    const operator = ref(false);
    const settingsValue = ref<Settings | null>(null);
    const categoryIds = ref<CategoryIds>({ settings: null, access: null, guests: null });

    const state = computed(() =>
        appState({
            loading: loading.value,
            anonymous: anonymous.value,
            ctFailed: ctFailed.value,
            settings: settings.value,
            role: role.value,
            operator: operator.value,
        }),
    );

    async function load(): Promise<void> {
        const me = (await ct.whoami()).id;
        const permissions = await ct.globalPermissions();
        if (!permissions.view) {
            // Without `view` nothing can be read; "no access" is the answer, not "not set up".
            settings.value = 'ok';
            settingsValue.value = null;
            role.value = 'none';
            operator.value = false;
            return;
        }
        operator.value = await loadOperator(ct, me, permissions);
        const moduleId = await ct.moduleId(EXTENSION_KEY);
        const categories = moduleId === null ? [] : await ct.categories(moduleId);
        const idOf = (name: string): number | null => categories.find((c) => c.name === name)?.id ?? null;
        const ids: CategoryIds = { settings: idOf('settings'), access: idOf('access'), guests: idOf('guests') };
        categoryIds.value = ids;
        role.value = ids.settings === null || ids.guests === null ? 'none' : roleOf(permissions, { settings: ids.settings, guests: ids.guests });
        // Categories that aren't there (yet) are "settings missing": the setup creates them. `access` is required only
        // for those who see it (admin and operator); managers may not see it.
        const needsAccess = role.value === 'admin' || operator.value;
        if (ids.settings === null || ids.guests === null || (needsAccess && ids.access === null)) {
            settings.value = 'missing';
            settingsValue.value = null;
            return;
        }
        const read = await store.readSettings();
        // `access` matters here only for a newer schema or duplicates; one that can't be read stops nobody here.
        const access = await store.readAccess().catch(() => null);
        settings.value = read.state;
        settingsValue.value = read.state === 'ok' ? read.value : null;
        if (access?.state === 'newer' || access?.state === 'duplicates') {
            if (read.state !== 'newer') settings.value = access.state;
        }
    }

    let started: Promise<void> | null = null;
    /** Keeps showing the last result while reading again (no flicker through "loading"); every branch overwrites it. */
    function reset(): void {
        anonymous.value = false;
        ctFailed.value = false;
        error.value = null;
    }
    function reload(): Promise<void> {
        started = null;
        reset();
        return start();
    }
    function start(): Promise<void> {
        started ??= (async () => {
            try {
                await load();
            } catch (e) {
                if (e instanceof NotAuthenticatedError) anonymous.value = true;
                else {
                    ctFailed.value = true;
                    error.value = e;
                }
            }
            loading.value = false;
        })();
        return started;
    }

    return { state, role, operator, settings: settingsValue, categoryIds, error, start, reload };
}

export const APP_STATE_KEY: InjectionKey<AppStateHandle> = Symbol('appState');

/** App.vue provides its handle once; pages read it with `useAppStateHandle()`. */
export function provideAppState(handle: AppStateHandle): void {
    provide(APP_STATE_KEY, handle);
}

export function useAppStateHandle(): AppStateHandle {
    const handle = inject(APP_STATE_KEY, null);
    if (!handle) throw new Error('No app state provided');
    return handle;
}
