// Adapted from ct-pass-store extension/src/app/app-state.ts (without backend, OAuth and key rows)
/**
 * The app state as a pure function (spec section 8.5) and the role-derived parts of the frame. None of this authorizes
 * anything: ChurchTools decides every request from its rights. These values only choose what to draw.
 */
import type { Settings } from '@/model/schemas';
import type { Read } from '@/store/repository';
import type { Role } from '@/setup/role';

export type AppState =
    | 'loading'
    | 'anonymous'
    | 'ct-error'
    | 'no-access'
    | 'newer-schema'
    | 'duplicates'
    | 'setup-needed'
    | 'admin'
    | 'manager';

export interface AppStateInputs {
    /** Startup hasn't decided yet. */
    loading: boolean;
    /** `whoami` says nobody is logged in. */
    anonymous: boolean;
    /** ChurchTools couldn't be read (an outage must not look like "not set up"). */
    ctFailed: boolean;
    /** The state of `settings` (or of `access` when that one is newer or has duplicates); `null` when not read. */
    settings: Read<Settings>['state'] | null;
    role: Role;
    /** Super admin holding `view` and `create custom category`. */
    operator: boolean;
}

/** First match wins. */
export function appState(i: AppStateInputs): AppState {
    if (i.loading) return 'loading';
    if (i.anonymous) return 'anonymous';
    if (i.ctFailed) return 'ct-error';
    if (i.settings === 'newer') return 'newer-schema';
    if (i.settings === 'duplicates') return 'duplicates';
    // missing, legacy, invalid (or never read): whatever the rights, the setup comes first.
    if (i.settings !== 'ok') return 'setup-needed';
    if (i.role === 'none') return 'no-access';
    return i.role;
}

export type RouteRequirement = 'admin' | 'operator';

/**
 * What the frame shows for a route: the page, the missing-rights banner (a state that has pages, but not this one), or
 * a state page. In `setup-needed` the operator gets a page (the setup wizard) on any path.
 */
export function routeView(
    s: AppState,
    _path: string,
    requires?: RouteRequirement,
    operator = false,
): 'page' | 'missing-rights' | 'state' {
    if (s === 'setup-needed') return operator ? 'page' : 'state';
    if (s !== 'admin' && s !== 'manager') return 'state';
    if (requires === 'admin' && s !== 'admin') return 'missing-rights';
    if (requires === 'operator' && !operator) return 'missing-rights';
    return 'page';
}

/** The navigation items by state (paths, in order). */
export function navFor(s: AppState): string[] {
    if (s === 'admin') return ['/guests', '/settings', '/about'];
    if (s === 'manager') return ['/guests', '/about'];
    return [];
}
