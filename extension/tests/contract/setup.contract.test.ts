import fs from 'node:fs';
import path from 'node:path';
import type { AxiosInstance } from 'axios';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ChurchToolsClient } from '@churchtools/churchtools-client';
import { createClient, createCtApi, CtForbiddenError, CtRateLimitedError, type CtApi, type DomainRight, type PermissionCatalog, type PermissionChange } from 'ct-utils';
import { eventuallyCt, tempLabel } from 'ct-utils/testing';
import { EXTENSION_KEY } from '@/config';
import { SCHEMA_VERSION, type Access } from '@/model/schemas';
import { checkRights, loadRightsInput, type RightsFinding } from '@/setup/check-rights';
import { ensureCategories, grantOperator } from '@/setup/provision/categories';
import { ensureGroup } from '@/setup/provision/groups';
import { revokeOne } from '@/setup/repair';
import { CATEGORY_NAMES, changesFor, type CategoryName, type RightIds } from '@/setup/rights';

/**
 * The live contract run of the setup wizard's ChurchTools calls and of the rights check/revoke, against the test
 * instance "jeremia" only (the one live run of the extension).
 * `npm run test:contract` (scripts/contract.sh) reads `CT_API_URL` from ct-pass-store's backend/phpunit.xml into this
 * process (the token isn't needed: no call of this run uses it). The operator is ct-pass-store's admin fixture user
 * (`backend/tests/Contract/fixtures/admin_users.json`, read only, kept in memory), logged in with a cookie session as
 * the server's contract run does (the token's service user has no `administer persons`, measured 2026-11-21).
 *
 * On the instance: the leftovers of an earlier run are removed first (groups whose name starts with `tempLabel`, a
 * `ctradius` module of that name). Created and removed again, also when a case fails (last in, first out): three
 * groups named `tempLabel …` (their roles' rights first), a `ctradius` module of that name when the extension isn't
 * installed, and the operator's own category rights (put back exactly as they were). Created and kept: the missing
 * ones of the categories `settings`, `access`, `guests` of an installed module. Never written: any category value,
 * any group, person or right the run didn't create (except the operator's own grants, restored).
 */

// ---------------------------------------------------------------------------------------------------------------
// Credentials, the instance guard and redaction

const RAW_URL = process.env.CT_API_URL ?? '';

/** The instance root (`https://<host>`); throws, naming no value, unless it is jeremia. */
function instanceRoot(): URL {
    let url: URL;
    try {
        url = new URL(RAW_URL);
    } catch {
        throw new Error('contract: CT_API_URL is missing or unreadable (scripts/contract.sh reads it from ct-pass-store backend/phpunit.xml)');
    }
    if (url.protocol !== 'https:') throw new Error('contract: CT_API_URL is not https; aborting before any request');
    // Owner's rule: an https host on *.church.tools whose first label is `jeremia` or starts with `jeremia-`.
    const labels = url.hostname.toLowerCase().split('.');
    const jeremia = labels.length === 3 && labels[1] === 'church' && labels[2] === 'tools' && /^jeremia(-[a-z0-9-]+)?$/.test(labels[0]!);
    if (!jeremia) throw new Error('contract: CT_API_URL is not the jeremia test instance; aborting before any request');
    return url;
}

// Thrown at import: the file fails before any case, and before any request.
const ROOT = instanceRoot();
const SECRETS: string[] = [];
const addSecrets = (...values: string[]) => {
    SECRETS.push(...values.filter((v) => v.length >= 3));
    SECRETS.sort((a, b) => b.length - a.length);
};
addSecrets(RAW_URL, ROOT.origin, ROOT.host, ROOT.hostname);
const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function redact(text: string): string {
    let out = text.replace(/\b(Login|Bearer)\s+[^\s"'`,;]+/gi, '$1 <redacted>');
    for (const s of SECRETS) out = out.replace(new RegExp(escapeRegExp(s), 'gi'), '<redacted>');
    return out;
}

/** Name, message, status and a short body of anything thrown; never config or request (they hold the header). */
function describeError(e: unknown): string {
    if (e === null || typeof e !== 'object') return String(e);
    const x = e as { name?: unknown; message?: unknown; status?: unknown; missing?: unknown; response?: { status?: unknown; data?: unknown } };
    const parts = [`${typeof x.name === 'string' ? x.name : 'Error'}: ${typeof x.message === 'string' ? x.message : ''}`];
    if (typeof x.status === 'number') parts.push(`status ${x.status}`);
    if (typeof x.missing === 'string') parts.push(`missing ${x.missing}`);
    if (x.response && typeof x.response === 'object') {
        if (x.response.status !== undefined) parts.push(`response ${String(x.response.status)}`);
        if (x.response.data !== undefined) parts.push(`body ${JSON.stringify(x.response.data).slice(0, 300)}`);
    }
    const cause = (e as { cause?: unknown }).cause;
    if (cause !== undefined) parts.push(`cause: ${describeError(cause)}`);
    return parts.join(', ');
}

/** Runs `fn`; whatever it throws comes back as a plain Error with a redacted message and no stack. */
async function guarded<T>(fn: () => Promise<T>): Promise<T> {
    try {
        return await fn();
    } catch (e) {
        const safe = new Error(redact(describeError(e)));
        safe.stack = safe.message;
        throw safe;
    }
}

const report = (line: string) => console.info(redact(`[contract] ${line}`));

// ---------------------------------------------------------------------------------------------------------------
// ChurchTools' rate limiter: a 429 is waited out (at least 60 s as ChurchTools asks, at most 90 s), three times at most

const RATE_TRIES = 3;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The wait a 429 asks for, or `null` for any other error: `CtRateLimitedError` of the layer, or a raw client 429. */
function rateLimitWait(e: unknown): number | null {
    if (e instanceof CtRateLimitedError) return e.retryAfterMs;
    const r = (e as { response?: { status?: unknown; headers?: Record<string, unknown> } } | null)?.response;
    if (r?.status !== 429) return null;
    const h = r.headers?.['retry-after'];
    return typeof h === 'string' && /^\d+$/.test(h.trim()) ? Number(h.trim()) * 1000 : 60_000;
}

async function waitingOut429<T>(call: () => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
        try {
            return await call();
        } catch (e) {
            const wait = rateLimitWait(e);
            if (wait === null || attempt >= RATE_TRIES) throw e;
            const ms = Math.min(Math.max(wait, 60_000), 90_000);
            report(`rate limited by ChurchTools; waiting ${ms / 1000} s (attempt ${attempt + 1} of ${RATE_TRIES})`);
            await sleep(ms);
        }
    }
}

/**
 * Every call of `api` with 429s waited out. Test infrastructure only: the wizard's code under test is unchanged, and
 * without it `loadRightsInput` would turn a 429 into `unknown` and the polling would hit the limiter every second.
 */
function rateAware(api: CtApi): CtApi {
    return new Proxy(api, {
        get(target, prop, receiver) {
            const value = Reflect.get(target, prop, receiver) as unknown;
            return typeof value === 'function' ? (...args: unknown[]) => waitingOut429(() => (value as (...a: unknown[]) => Promise<unknown>).apply(target, args)) : value;
        },
    });
}

// ---------------------------------------------------------------------------------------------------------------
// Undo steps: last in, first out; every step runs, failures are collected and fail the run

class Cleanup {
    private steps: { label: string; run: () => Promise<void> }[] = [];
    readonly done: string[] = [];
    add(label: string, run: () => Promise<void>): void {
        this.steps.push({ label, run });
    }
    async runAll(): Promise<string[]> {
        const failures: string[] = [];
        for (let step = this.steps.pop(); step; step = this.steps.pop()) {
            try {
                await waitingOut429(step.run);
                this.done.push(step.label);
            } catch (e) {
                failures.push(`${step.label}: ${redact(describeError(e))}`);
            }
        }
        return failures;
    }
}

// ---------------------------------------------------------------------------------------------------------------
// The run's own objects on the instance

const LABEL = tempLabel(EXTENSION_KEY);
const GROUP_NAMES = { admins: `${LABEL} admins`, guestManagers: `${LABEL} managers`, probe: `${LABEL} probe` } as const;
/** The operator's own rights the run may add (O1, `view custom category` -1, `create custom category`), restored after. */
const OWN_KEYS = ['view custom category', 'view custom data', 'create custom data', 'edit custom data', 'delete custom data', 'create custom category'] as const;

type Json = Record<string, unknown>;
const listOf = (data: unknown): Json[] => (Array.isArray(data) ? (data as Json[]) : []);
const sorted = (ids: readonly number[] | null | undefined) => [...(ids ?? [])].sort((a, b) => a - b);
const auth = (catalog: PermissionCatalog, key: string): number => {
    const id = catalog.get(key);
    if (id === undefined) throw new Error(`the rights catalog has no ${key}`);
    return id;
};
const selectionOf = (rights: DomainRight[], authId: number) => rights.find((r) => r.authId === authId)?.dataId;
/** A domain's rights as comparable text (per right its sorted selection), optionally without one right. */
const rightsText = (rights: DomainRight[], without?: number) =>
    JSON.stringify(
        rights
            .filter((r) => r.authId !== without)
            .map((r) => [r.authId, r.dataId === null ? null : sorted(r.dataId)])
            .sort((a, b) => Number(a[0]) - Number(b[0])),
    );

async function ourGroupIds(client: ChurchToolsClient): Promise<number[]> {
    const found = await waitingOut429(() => client.get<unknown>('/groups', { query: LABEL, limit: 100 }));
    return listOf(found)
        .filter((g) => typeof g.name === 'string' && g.name.startsWith(LABEL))
        .map((g) => Number(g.id));
}

/** Removes every right of every role of one of the run's groups, then the group; afterwards it must answer 404. */
async function removeGroup(ct: CtApi, groupId: number): Promise<void> {
    let roleIds: number[];
    try {
        roleIds = (await ct.groupRoles(groupId)).map((r) => r.id);
    } catch (e) {
        if (!(e instanceof Error && 'status' in e && (e as { status: number }).status === 404)) throw e;
        return;
    }
    for (const roleId of roleIds) {
        const changes = (await ct.domainPermissions('group_role', roleId)).map(
            (r): PermissionChange => ({ domainType: 'group_role', domainId: roleId, operation: 'delete', authId: r.authId }),
        );
        if (changes.length > 0) await ct.applyPermissions(changes);
    }
    await ct.deleteGroup(groupId);
    await eventuallyCt(async () => {
        await expect(ct.groupDetails(groupId)).rejects.toMatchObject({ status: 404 });
    });
}

interface Module {
    id: number;
    name: string;
}
async function findModule(client: ChurchToolsClient): Promise<Module | null> {
    const m = listOf(await waitingOut429(() => client.get<unknown>('/custommodules'))).find((x) => x.shorty === EXTENSION_KEY);
    return m ? { id: Number(m.id), name: String(m.name) } : null;
}

/**
 * Deletes a `ctradius` module the run created (named `LABEL`) with its categories. The operator grants itself
 * `delete custom category` on all of them first; the module's rights vanish with it.
 */
async function removeModule(ct: CtApi, client: ChurchToolsClient, moduleId: number, operatorId: number): Promise<void> {
    const catalog = await ct.permissionDefinitions();
    const del = catalog.get(`${EXTENSION_KEY}:delete custom category`);
    const view = catalog.get(`${EXTENSION_KEY}:view custom category`);
    if (del !== undefined && view !== undefined) {
        await ct.applyPermissions([
            { domainType: 'person', domainId: operatorId, operation: 'save', authId: view, dataId: [-1] },
            { domainType: 'person', domainId: operatorId, operation: 'save', authId: del, dataId: [-1] },
        ]);
    }
    for (const c of await ct.categories(moduleId)) {
        await eventuallyCt(() => ct.deleteCategory(moduleId, c.id));
    }
    await waitingOut429(() => client.deleteApi(`/custommodules/${moduleId}`));
    const left = await findModule(client);
    if (left?.id === moduleId) throw new Error(`module ${moduleId} is still listed after DELETE`);
}

/** The operator's own (direct) grants of `authIds`, to put back exactly: `replace` a selection, `delete` an absent one. */
async function restoreOwnGrants(ct: CtApi, operatorId: number, authIds: number[]): Promise<() => Promise<void>> {
    const before = (await ct.domainPermissions('person', operatorId)).filter((r) => authIds.includes(r.authId));
    const text = rightsText(before);
    const what =
        `person ${operatorId} (admin fixture) must hold exactly these direct ctradius grants [authId, selection] of authIds ` +
        `${JSON.stringify(authIds)}: ${text} (an authId not listed = not granted directly)`;
    // Recorded before the first change: a killed run leaves the snapshot behind (output and file), never a new baseline.
    report(`operator rights snapshot: ${what}`);
    fs.mkdirSync(path.dirname(SNAPSHOT_FILE), { recursive: true });
    fs.writeFileSync(SNAPSHOT_FILE, `${JSON.stringify({ takenAt: new Date().toISOString(), personId: operatorId, authIds, grants: JSON.parse(text), restore: what }, null, 2)}\n`);
    return async () => {
        try {
            await putBack();
        } catch (e) {
            throw new Error(`RESTORE BY HAND: ${what}; then delete ${SNAPSHOT_REL}; ${describeError(e)}`, { cause: e });
        }
        fs.rmSync(SNAPSHOT_FILE, { force: true });
    };
    async function putBack() {
        const changes = authIds.flatMap((authId): PermissionChange[] => {
            const was = before.find((r) => r.authId === authId);
            if (!was) return [{ domainType: 'person', domainId: operatorId, operation: 'delete', authId }];
            // A flag held before stays held (the run only adds); a selection is written back as it was.
            return was.dataId === null ? [] : [{ domainType: 'person', domainId: operatorId, operation: 'replace', authId, dataId: was.dataId }];
        });
        await ct.applyPermissions(changes);
        await eventuallyCt(async () => {
            const now = (await ct.domainPermissions('person', operatorId)).filter((r) => authIds.includes(r.authId));
            expect(rightsText(now)).toBe(text);
        });
    }
}

/** Where the operator's rights snapshot waits until its verified restore (gitignored). */
const SNAPSHOT_REL = 'extension/tests/contract/.cache/operator-rights-snapshot.json';
const SNAPSHOT_FILE = path.resolve(import.meta.dirname, '.cache/operator-rights-snapshot.json');

/** A snapshot left by an earlier run means its restore never happened: refuse before any request. */
function refuseUnrestoredSnapshot(): void {
    if (!fs.existsSync(SNAPSHOT_FILE)) return;
    let restore = '(unreadable)';
    try {
        restore = String((JSON.parse(fs.readFileSync(SNAPSHOT_FILE, 'utf8')) as { restore?: unknown }).restore);
    } catch {
        // named as unreadable
    }
    throw new Error(`contract: a previous run did not restore the operator's rights. Restore by hand: ${restore}; then delete ${SNAPSHOT_REL} and start again`);
}

// ---------------------------------------------------------------------------------------------------------------
// The operator: ct-pass-store's admin fixture user, logged in with a cookie session (as the server's contract run)

interface FixtureUser {
    id: number;
    username: string;
    pwd: string;
}

/** The first entry of admin_users.json (read only); its name and password join the redacted secrets. */
function adminFixture(): FixtureUser {
    const dir = path.join(process.env.CT_PASS_STORE_DIR || path.resolve(import.meta.dirname, '../../../../ct-pass-store'), 'backend/tests/Contract/fixtures');
    let first: Partial<FixtureUser> | undefined;
    try {
        first = (JSON.parse(fs.readFileSync(path.join(dir, 'admin_users.json'), 'utf8')) as Partial<FixtureUser>[])[0];
    } catch {
        throw new Error('contract prerequisite: ct-pass-store backend/tests/Contract/fixtures/admin_users.json is missing or unreadable');
    }
    const user = first ?? {};
    if (!Number.isSafeInteger(user.id) || typeof user.username !== 'string' || user.username === '' || typeof user.pwd !== 'string' || user.pwd === '') {
        throw new Error('contract prerequisite: the first entry of admin_users.json needs an integer id, username and pwd');
    }
    addSecrets(user.username, user.pwd);
    return user as FixtureUser;
}

/** Session cookies (name → value). */
class CookieJar {
    private cookies = new Map<string, string>();
    store(setCookie: readonly string[] | string | undefined): void {
        for (const line of typeof setCookie === 'string' ? [setCookie] : (setCookie ?? [])) {
            const pair = line.split(';', 1)[0]!;
            const eq = pair.indexOf('=');
            if (eq > 0) {
                const value = pair.slice(eq + 1).trim();
                addSecrets(value);
                this.cookies.set(pair.slice(0, eq).trim(), value);
            }
        }
    }
    header(): string | null {
        return this.cookies.size === 0 ? null : [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    }
}

/** `POST /login` as the fixture user; a `429` is waited out (`Retry-After`, else 60 s, at most 90 s), twice at most. */
async function login(user: FixtureUser): Promise<CookieJar> {
    const jar = new CookieJar();
    const send = async () => {
        const r = await fetch(`${ROOT.origin}/api/login`, {
            method: 'POST',
            headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: user.username, password: user.pwd }),
            redirect: 'manual',
            signal: AbortSignal.timeout(30_000),
        });
        jar.store(r.headers.getSetCookie());
        let status: unknown;
        try {
            status = ((await r.json()) as { data?: { status?: unknown } }).data?.status;
        } catch {
            status = undefined;
        }
        return { code: r.status, ok: r.status === 200 && status === 'success', retryAfter: r.headers.get('Retry-After') };
    };
    let a = await send();
    for (let retry = 0; retry < 2 && a.code === 429; retry++) {
        const seconds = a.retryAfter !== null && /^\d+$/.test(a.retryAfter.trim()) ? Number(a.retryAfter.trim()) : 60;
        await new Promise((r) => setTimeout(r, Math.min(seconds, 90) * 1000));
        a = await send();
    }
    if (!a.ok) throw new Error(`login of the admin fixture person ${user.id} answered ${a.code}`);
    return jar;
}

/**
 * The real client (`createClient`) carrying the session's cookies (adapted from ct-pass-store
 * extension/tests/contract/ct-session.ts `ctApiFor`). A rejected request leaves only status, `retry-after` and body:
 * the config and request hold the cookie.
 */
function sessionClient(jar: CookieJar): ChurchToolsClient {
    const c = createClient({ baseUrl: ROOT.origin, timeoutMs: 30_000 });
    // The client's axios instance is private; reaching into it is test-only, to attach the session's cookies.
    const ax = (c as unknown as { ax: AxiosInstance }).ax;
    ax.interceptors.request.use((config) => {
        const cookie = jar.header();
        if (cookie) config.headers.set('Cookie', cookie);
        return config;
    });
    ax.interceptors.response.use(
        (response) => {
            jar.store(response.headers['set-cookie'] as string[] | undefined);
            return response;
        },
        (error: { code?: unknown; response?: { status?: unknown; headers?: Record<string, unknown>; data?: unknown } }) => {
            const r = error.response;
            if (r && typeof r.status === 'number') {
                jar.store(r.headers?.['set-cookie'] as string[] | undefined);
                const retryAfter = r.headers?.['retry-after'];
                return Promise.reject({ response: { status: r.status, headers: typeof retryAfter === 'string' ? { 'retry-after': retryAfter } : {}, data: r.data } });
            }
            return Promise.reject(new Error(`ChurchTools network error ${typeof error.code === 'string' ? error.code : 'without a code'}`));
        },
    );
    return c;
}

// ---------------------------------------------------------------------------------------------------------------
// Shared state of the cases (they build on each other and run in order)

const cleanup = new Cleanup();
let ct: CtApi;
let client: ChurchToolsClient;
let operatorId = 0;
let moduleId = 0;
let moduleCreated = false;
let catalog: PermissionCatalog;
let categories: Record<CategoryName, number>;
let ids: RightIds;
let access: Access;
const groups: Partial<Record<keyof typeof GROUP_NAMES, { groupId: number; roleIds: number[] }>> = {};

const need = <T>(value: T | undefined, what: string): T => {
    if (value === undefined) throw new Error(`${what} is not set up (an earlier case failed)`);
    return value;
};

async function tempGroup(kind: keyof typeof GROUP_NAMES) {
    const result = await ensureGroup(ct, { kind: 'new', name: GROUP_NAMES[kind] }, [], (groupId) => {
        cleanup.add(`temporary group ${kind} (${groupId}) deleted with its roles' rights`, () => removeGroup(ct, groupId));
    });
    expect(result.createdBySetup).toBe(true);
    expect(result.roleIds.length).toBeGreaterThan(0);
    groups[kind] = { groupId: result.groupId, roleIds: result.roleIds };
    return result;
}

/** The findings about the table's two groups (their rows) and anything held through one of the run's groups. */
async function check(): Promise<{ table: RightsFinding[]; ours: RightsFinding[]; others: RightsFinding[]; apiUser: RightsFinding[] }> {
    const findings = checkRights(await loadRightsInput(ct, ids, access));
    const ourGroups = new Set(Object.values(groups).map((g) => g.groupId));
    const ourRoles = new Set(Object.values(groups).flatMap((g) => g.roleIds));
    const isOurs = (f: RightsFinding) =>
        typeof f.holder !== 'string' && ((f.holder.groupId !== undefined && ourGroups.has(f.holder.groupId)) || (f.holder.roleId !== undefined && ourRoles.has(f.holder.roleId)));
    return {
        table: findings.filter((f) => f.holder === 'admins' || f.holder === 'guestManagers'),
        apiUser: findings.filter((f) => f.holder === 'apiUser'),
        ours: findings.filter(isOurs),
        others: findings.filter((f) => typeof f.holder !== 'string' && !isOurs(f)),
    };
}

beforeAll(() =>
    guarded(async () => {
        refuseUnrestoredSnapshot();
        const admin = adminFixture();
        client = sessionClient(await login(admin));
        ct = rateAware(createCtApi(client, EXTENSION_KEY));
        operatorId = (await ct.whoami()).id;
        if (operatorId !== admin.id) throw new Error('contract: the session is not the admin fixture person');
        try {
            await ct.permissionDefinitions();
        } catch (e) {
            if (e instanceof CtForbiddenError) throw new Error('contract prerequisite: the admin fixture person needs "administer persons" (it is the wizard\'s operator)', { cause: e });
            throw e;
        }

        // Runs last: nothing of the run is left.
        cleanup.add('no leftovers on the instance', async () => {
            const left = await ourGroupIds(client);
            if (left.length > 0) throw new Error(`groups left: ${left.join(', ')}`);
            const mod = await findModule(client);
            if (mod?.name === LABEL) throw new Error(`module ${mod.id} left`);
        });

        // Leftovers of an earlier run first.
        for (const groupId of await ourGroupIds(client)) {
            await removeGroup(ct, groupId);
            report(`removed leftover group ${groupId}`);
        }
        const stale = await findModule(client);
        if (stale?.name === LABEL) {
            await removeModule(ct, client, stale.id, operatorId);
            report(`removed leftover module ${stale.id}`);
        }

        // The ctradius module: the installed extension's, or one the run creates (and removes with its categories).
        const installed = await findModule(client);
        if (installed) {
            moduleId = installed.id;
        } else {
            const created = await waitingOut429(() => client.post<Json>('/custommodules', { name: LABEL, shorty: EXTENSION_KEY, description: LABEL, sortKey: 100 }));
            moduleId = Number(created.id);
            if (!Number.isSafeInteger(moduleId) || moduleId <= 0) throw new Error('creating the ctradius module gave no id');
            moduleCreated = true;
            cleanup.add(`temporary module ${moduleId} deleted with its categories`, () => removeModule(ct, client, moduleId, operatorId));
        }
        report(`ctradius module: ${moduleCreated ? 'created by the run (removed afterwards)' : 'installed extension'}`);

        // A module just created may take a moment to show up in the rights catalog.
        await eventuallyCt(async () => void auth(await ct.permissionDefinitions(), `${EXTENSION_KEY}:view`));
        catalog = await ct.permissionDefinitions();
        // The operator's own grants are put back exactly (a created module takes them with it).
        if (!moduleCreated) {
            const restore = await restoreOwnGrants(ct, operatorId, OWN_KEYS.map((k) => auth(catalog, `${EXTENSION_KEY}:${k}`)));
            cleanup.add(`person ${operatorId} (admin fixture, operator): own ctradius rights restored and read back`, restore);
        }
        // The wizard's operator holds `create custom category` (operator check); granted here if it doesn't.
        const create = auth(catalog, `${EXTENSION_KEY}:create custom category`);
        const own = (await ct.permissionOrigins(operatorId)).find((o) => o.authId === create);
        if (!own || own.effectiveValue !== true || !own.originTypes.some((t) => t !== 'superAdmin')) {
            await ct.applyPermissions([{ domainType: 'person', domainId: operatorId, operation: 'save', authId: create }]);
            report('operator: create custom category granted for the run');
        }
    }),
);

afterAll(async () => {
    const failures = await cleanup.runAll();
    if (cleanup.done.length > 0) report(`cleanup: ${cleanup.done.join('; ')}`);
    // End the admin fixture's session; a failed logout is reported, it doesn't fail the run.
    if (client) {
        try {
            await waitingOut429(() => client.get('/logout'));
            report('admin fixture session logged out');
        } catch (e) {
            report(`logout not confirmed (${redact(describeError(e)).slice(0, 120)})`);
        }
    }
    if (failures.length > 0) {
        report(`cleanup WARNING, check the instance by hand: ${failures.join('; ')}`);
        throw new Error(redact(`Cleanup failed: ${failures.join('; ')}`));
    }
});

describe('setup wizard ChurchTools calls against jeremia', () => {
    it('ensureCategories finds or creates settings, access and guests; grantOperator gives O1', () =>
        guarded(async () => {
            const result = await ensureCategories(ct, moduleId);
            categories = result.ids;
            expect(Object.keys(categories).sort()).toEqual([...CATEGORY_NAMES].sort());
            if (moduleCreated) expect(result.created).toEqual([...CATEGORY_NAMES]);
            report(`categories created by the run: ${result.created.length > 0 ? result.created.join(', ') : 'none'}`);
            // A second run finds all three and creates nothing.
            const again = await ensureCategories(ct, moduleId);
            expect(again.created).toEqual([]);
            expect(again.ids).toEqual(categories);
            await grantOperator(ct, operatorId, { catalog, categories });
        }),
    );

    it('ensureGroup creates two temporary teams; changesFor grants the table rows; checkRights reads them all ok', () =>
        guarded(async () => {
            need(categories, 'categories');
            const admins = await tempGroup('admins');
            const managers = await tempGroup('guestManagers');
            ids = { catalog, categories, managersGroupId: managers.groupId };
            access = { schema: SCHEMA_VERSION, revision: 0, groups: { admins: { groupId: admins.groupId }, guestManagers: { groupId: managers.groupId } } };
            await ct.applyPermissions(changesFor('admins', { kind: 'group', roleIds: admins.roleIds }, ids));
            await ct.applyPermissions(changesFor('guestManagers', { kind: 'group', roleIds: managers.roleIds }, ids));
            await eventuallyCt(async () => {
                const { table, ours, apiUser } = await check();
                expect(table.length).toBeGreaterThan(0);
                expect(table.filter((f) => f.kind !== 'ok')).toEqual([]);
                // No API user in `access` (the run creates no person): its rows are `missing`, never `ok`.
                expect(apiUser.length).toBeGreaterThan(0);
                expect(apiUser.every((f) => f.kind === 'missing')).toBe(true);
                expect(ours).toEqual([]);
            }, 60);
            const { table, others } = await check();
            report(`checkRights: ${table.length} table rows ok on ${admins.roleIds.length} + ${managers.roleIds.length} roles; ${others.length} findings about holders outside the run (not asserted)`);
        }),
    );

    it('an extra right on a table group is reported as extra with a one-ID revoke; revokeOne removes just that ID', () =>
        guarded(async () => {
            const managers = need(groups.guestManagers, 'the managers group');
            const roleId = managers.roleIds[0]!;
            const createData = auth(catalog, `${EXTENSION_KEY}:create custom data`);
            // M3 gives `create custom data` on guests; access is outside the table for managers.
            await ct.applyPermissions([{ domainType: 'group_role', domainId: roleId, operation: 'save', authId: createData, dataId: [categories.access] }]);
            let extra: RightsFinding | undefined;
            await eventuallyCt(async () => {
                const { ours, table } = await check();
                expect(table.filter((f) => f.kind !== 'ok')).toEqual([]);
                extra = ours.find((f) => f.kind === 'extra' && f.right === `${EXTENSION_KEY}:create custom data` && f.category === 'access');
                expect(extra).toMatchObject({
                    holder: { groupId: managers.groupId, roleId },
                    revoke: { domainType: 'group_role', domainId: roleId, operation: 'delete', authId: createData, dataId: [categories.access] },
                });
                expect(ours.filter((f) => f !== extra)).toEqual([]);
            }, 60);
            await revokeOne(ct, extra!);
            await eventuallyCt(async () => {
                const rights = await ct.domainPermissions('group_role', roleId);
                expect(sorted(selectionOf(rights, createData))).toEqual([categories.guests]);
                const { ours, table } = await check();
                expect(ours).toEqual([]);
                expect(table.filter((f) => f.kind !== 'ok')).toEqual([]);
            }, 60);
        }),
    );

    it('R8: save [a, b] on a role\'s view custom data, then delete [a] leaves exactly [b]', () =>
        guarded(async () => {
            need(categories, 'categories');
            const probe = await tempGroup('probe');
            const roleId = probe.roleIds[0]!;
            const viewData = auth(catalog, `${EXTENSION_KEY}:view custom data`);
            const [a, b] = [categories.settings, categories.guests];
            await ct.applyPermissions([{ domainType: 'group_role', domainId: roleId, operation: 'save', authId: viewData, dataId: [a, b] }]);
            await eventuallyCt(async () => expect(sorted(selectionOf(await ct.domainPermissions('group_role', roleId), viewData))).toEqual(sorted([a, b])));
            await ct.applyPermissions([{ domainType: 'group_role', domainId: roleId, operation: 'delete', authId: viewData, dataId: [a] }]);
            await eventuallyCt(async () => expect(selectionOf(await ct.domainPermissions('group_role', roleId), viewData)).toEqual([b]));
            report('R8: delete [a] of [a, b] left exactly [b]');
        }),
    );

    it('R9: a role holding only [-1] on a right, delete [-1]: the right is gone, nothing else on the role changed', () =>
        guarded(async () => {
            const probe = need(groups.probe, 'the probe group');
            const roleId = probe.roleIds[0]!;
            const editData = auth(catalog, `${EXTENSION_KEY}:edit custom data`);
            const view = auth(catalog, `${EXTENSION_KEY}:view`);
            // Something else on the role, to see it unchanged: the module flag (besides R8's view custom data [b]).
            await ct.applyPermissions([
                { domainType: 'group_role', domainId: roleId, operation: 'save', authId: view },
                { domainType: 'group_role', domainId: roleId, operation: 'save', authId: editData, dataId: [-1] },
            ]);
            let before = '';
            await eventuallyCt(async () => {
                const rights = await ct.domainPermissions('group_role', roleId);
                expect(selectionOf(rights, editData)).toEqual([-1]);
                expect(rights.some((r) => r.authId === view)).toBe(true);
                before = rightsText(rights, editData);
            });
            await ct.applyPermissions([{ domainType: 'group_role', domainId: roleId, operation: 'delete', authId: editData, dataId: [-1] }]);
            await eventuallyCt(async () => {
                const rights = await ct.domainPermissions('group_role', roleId);
                expect(rights.find((r) => r.authId === editData)).toBeUndefined();
                expect(rightsText(rights, editData)).toBe(before);
            });
            report('R9: delete [-1] removed the right, the role\'s other rights unchanged');
        }),
    );

    it('R5 (informational): categories without the module right view, with view custom data on them', () =>
        guarded(async () => {
            try {
                need(categories, 'categories');
                const viewId = auth(catalog, `${EXTENSION_KEY}:view`);
                const origin = (await ct.permissionOrigins(operatorId)).find((o) => o.authId === viewId);
                const ownView = origin !== undefined && origin.effectiveValue === true && origin.originTypes.some((t) => t !== 'superAdmin');
                if (ownView) {
                    report(`R5: skipped; the operator (admin fixture) holds ${EXTENSION_KEY}:view through ${origin.originTypes.join(', ')} (removing it from an existing person is out of scope, no person is created)`);
                    return;
                }
                const effective = (await ct.globalPermissions()).view;
                const listed = (await ct.categories(moduleId)).map((c) => c.name).filter((n) => (CATEGORY_NAMES as readonly string[]).includes(n));
                let values: string;
                try {
                    values = `${(await ct.values(moduleId, categories.settings)).length} values readable`;
                } catch (e) {
                    values = `values not readable (${redact(describeError(e)).slice(0, 120)})`;
                }
                report(
                    `R5: without an own ${EXTENSION_KEY}:view (origins: ${origin ? origin.originTypes.join(', ') : 'none'}; effective view ${String(effective)}), with view custom category/data on the three: categories listed [${listed.sort().join(', ')}], settings ${values}`,
                );
            } catch (e) {
                report(`R5: could not be measured (${redact(describeError(e)).slice(0, 200)})`);
            }
        }),
    );
});
