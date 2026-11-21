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

    /** Everything one load decides, assigned to the refs at once. */
    interface Result {
        settings: SettingsState | null;
        settingsValue: Settings | null;
        role: Role;
        operator: boolean;
        categoryIds: CategoryIds;
        anonymous: boolean;
        ctFailed: boolean;
        error: unknown;
    }
    const NONE: CategoryIds = { settings: null, access: null, guests: null };
    const empty = (over: Partial<Result> = {}): Result => ({
        settings: null, settingsValue: null, role: 'none', operator: false, categoryIds: NONE,
        anonymous: false, ctFailed: false, error: null, ...over,
    });

    async function load(): Promise<Result> {
        const me = (await ct.whoami()).id;
        const permissions = await ct.globalPermissions();
        // Without `view` nothing can be read; "no access" is the answer, not "not set up".
        if (!permissions.view) return empty({ settings: 'ok' });
        const operatorNow = await loadOperator(ct, me, permissions);
        const moduleId = await ct.moduleId(EXTENSION_KEY);
        const categories = moduleId === null ? [] : await ct.categories(moduleId);
        const idOf = (name: string): number | null => categories.find((c) => c.name === name)?.id ?? null;
        const ids: CategoryIds = { settings: idOf('settings'), access: idOf('access'), guests: idOf('guests') };
        const roleNow: Role =
            ids.settings === null || ids.guests === null ? 'none' : roleOf(permissions, { settings: ids.settings, guests: ids.guests });
        const base = { operator: operatorNow, role: roleNow, categoryIds: ids };
        // Categories that aren't there (yet) are "settings missing": the setup creates them. `access` is required only
        // for those who see it (admin and operator); managers may not see it.
        const needsAccess = roleNow === 'admin' || operatorNow;
        if (ids.settings === null || ids.guests === null || (needsAccess && ids.access === null)) {
            return empty({ ...base, settings: 'missing' });
        }
        const read = await store.readSettings();
        // `access` matters here only for a newer schema or duplicates; one that can't be read stops nobody here.
        const access = await store.readAccess().catch(() => null);
        let settingsNow: SettingsState = read.state;
        if ((access?.state === 'newer' || access?.state === 'duplicates') && read.state !== 'newer') settingsNow = access.state;
        return empty({ ...base, settings: settingsNow, settingsValue: read.state === 'ok' ? read.value : null });
    }

    function apply(r: Result): void {
        settings.value = r.settings;
        settingsValue.value = r.settingsValue;
        role.value = r.role;
        operator.value = r.operator;
        categoryIds.value = r.categoryIds;
        anonymous.value = r.anonymous;
        ctFailed.value = r.ctFailed;
        error.value = r.error;
        loading.value = false;
    }

    let started: Promise<void> | null = null;
    /** Only the latest load may write: an older one that finishes last must not overwrite a newer result. */
    let generation = 0;

    function reload(): Promise<void> {
        started = null;
        return start();
    }

    /** Keeps showing the last result while reading again (no flicker through "loading"). */
    function start(): Promise<void> {
        started ??= (async () => {
            const mine = ++generation;
            let result: Result;
            try {
                result = await load();
            } catch (e) {
                result = e instanceof NotAuthenticatedError ? empty({ anonymous: true }) : empty({ ctFailed: true, error: e });
            }
            if (mine === generation) apply(result);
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
