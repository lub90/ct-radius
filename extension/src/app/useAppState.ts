// Adapted from ct-pass-store extension/src/app/useAppState.ts (without backend, OAuth and key rows)
import { computed, ref, type ComputedRef, type Ref } from 'vue';
import { CtForbiddenError, NotAuthenticatedError, type CtApi, type Permissions } from 'ct-utils';
import { EXTENSION_KEY } from '@/config';
import type { Settings } from '@/model/schemas';
import { isOperator } from '@/setup/provision/operator';
import { roleOf, type Role } from '@/setup/role';
import type { Read, RadiusStore } from '@/store/repository';
import { appState, type AppState } from './app-state';

export interface AppStateHandle {
    state: ComputedRef<AppState>;
    role: Ref<Role>;
    operator: Ref<boolean>;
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
            return;
        }
        operator.value = await loadOperator(ct, me, permissions);
        const moduleId = await ct.moduleId(EXTENSION_KEY);
        const categories = moduleId === null ? [] : await ct.categories(moduleId);
        const idOf = (name: string): number | undefined => categories.find((c) => c.shorty === name || c.name === name)?.id;
        const settingsId = idOf('settings');
        const guestsId = idOf('guests');
        // Categories that aren't there (yet) are "settings missing": the setup creates them.
        if (settingsId === undefined) {
            settings.value = 'missing';
            return;
        }
        const read = await store.readSettings();
        // `access` matters here only for a newer schema or duplicates; one that can't be read stops nobody here.
        const access = await store.readAccess().catch(() => null);
        settings.value = read.state;
        if (access?.state === 'newer' || access?.state === 'duplicates') {
            if (read.state !== 'newer') settings.value = access.state;
        }
        role.value = roleOf(permissions, { settings: settingsId, guests: guestsId ?? -1 });
    }

    let started: Promise<void> | null = null;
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

    return { state, role, operator, error, start };
}
