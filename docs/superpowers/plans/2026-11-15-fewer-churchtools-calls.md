# Fewer ChurchTools Calls Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A login whose username is known makes no ChurchTools call in ct-radius; a refresh job (own compose service, every 15 min) loads usernames, group assignments and guests ahead of time.

**Architecture:** A generic `SnapshotCache<T>` (SQLite via keyv, refresh lock, unknown-name marks, staleness rule) backs both modules. ct-groups loads `username → { id, groups }` plus the guest prefix; ct-guests loads the guest list. A new `refresh` CLI command runs every module's refresh; a second compose service runs it in a loop on a shared cache volume. One shared ChurchTools client sends `Authorization: Login <token>`.

**Tech Stack:** TypeScript (Node 24, ESM `module: nodenext`, relative imports end in `.js`), vitest 4, zod 4, keyv 5 + @keyv/sqlite 4, commander 14, pino, `@churchtools/churchtools-client` 1.5, Docker Compose.

**Spec:** [docs/superpowers/specs/2026-11-15-fewer-churchtools-calls-design.md](../specs/2026-11-15-fewer-churchtools-calls-design.md). Part one (already built): [2026-11-15-backend-cleanup-design.md](../specs/2026-11-15-backend-cleanup-design.md).

## Global Constraints

- **Tests are local and mocked only.** Never contact a live ChurchTools instance or backend.
- A refresh **replaces** a snapshot only after every load succeeded; on any error the old snapshot stays and the error is logged. Zero persons from `/persons` is an error.
- Unknown-name mark: **900 s**. Maximum snapshot age: **3600 s**. Lock wait in a login: **5000 ms**. Job interval: **900 s**.
- Snapshot older than the maximum age → try a refresh; if it fails, keep using the old snapshot and log an `error` naming the age.
- Group assignments only for the configured groups (`wifiAccessGroups`, `vlanMapping.assignments[].group`, `vlanMapping.assignmentsIfRequested[].group`), only members with `groupMemberStatus === "active"`. No configured groups → no member calls.
- Usernames are trimmed and lower-cased on both sides.
- A name starting with the guest prefix (lower-cased) never triggers a ct-groups refresh; it is "not found" for ct-groups.
- ct-groups' and ct-guests' unknown marks are separate.
- The FreeRADIUS call line and ct-radius' stdout contract stay unchanged; FreeRADIUS configs are not touched.
- Old configs keep loading: `cacheTimeout` becomes optional and gives a `warning` when present.
- Every ChurchTools request carries `Authorization: Login <token>` and `X-OnlyAuthenticated: 1`; no `whoami` re-login.
- Cache files live in `/ct-radius/cache/` on a named volume shared by both services; the container user is uid/gid 998.
- Run vitest from `typescript/`. Baseline: 31 files, 446 tests passing; `npx tsc --noEmit` clean.

## Review Focus

1. **Two persons whose usernames are equal after lower-casing:** the name must map to nobody (both dropped, `warning`), never to an arbitrary one of them. Task 3, `duplicate usernames are dropped`.
2. **`/groups/{id}/members` answering in an unexpected shape** (no numeric `personId`, no `groupMemberStatus`), or listing `waiting` members: the refresh fails and the old snapshot stays; waiting members never count. Task 3, `unrecognized member entry fails the refresh`, `waiting members are ignored`.
3. **The ct-guests extension not installed yet** (no `ctradius` module or `settings` category): the ct-groups refresh still succeeds with an empty prefix and a `warning`. Task 3, `missing guest extension gives empty prefix`.
4. **A refresh process that crashed and left its lock file behind:** the next refresh takes over a lock older than 60 s instead of waiting forever. Task 2, `stale lock is taken over`.
5. **Login and job writing the same SQLite file at the same moment** (two containers): no `SQLITE_BUSY` failure; the store uses a busy timeout. Task 2, `two caches on one file: one load, both see the result`.

---

### Task 1: One ChurchTools client with the Login header

**Files:**
- Modify: `typescript/src/core/churchtoolsSetup.ts` (add a factory)
- Modify: `typescript/src/core/CtAuthProvider.ts:27-50` (one client for all modules)
- Test: `typescript/tests/core/churchtoolsSetup.test.ts`

**Interfaces:**
- Produces: `createChurchToolsClient(serverUrl: string, loginToken: string): ChurchToolsClientType`. It constructs `new ChurchToolsClient(serverUrl)` **without** a login token (so no `401` → `whoami` interceptor), sets `client.ax.defaults.headers.common["Authorization"] = "Login " + loginToken`, calls `client.setNeedsAuthentication(true)`, and sets no cookie jar.
- `CtAuthProvider.loadModules` creates **one** client and passes it to every module factory.

- [ ] **Step 1: Write the failing test**

Capture requests by replacing the axios adapter: `client.ax.defaults.adapter = async (config) => { seen.push(config); return { data: { data: [] }, status: 200, statusText: "OK", headers: {}, config }; }`. Tests:
- `sends Authorization: Login <token> and X-OnlyAuthenticated: 1`: `await client.get("/persons/1")`; assert `seen[0].headers.Authorization === "Login tok"` and `seen[0].headers["X-OnlyAuthenticated"] === "1"`.
- `does not re-login on 401`: the adapter answers `401` once; `client.get` rejects, and no request to a URL containing `whoami` was made.
- `CtAuthProvider builds one client for all modules`: spy on the module factories (or on `createChurchToolsClient`) with two modules configured; the factory is called once.

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run tests/core/churchtoolsSetup.test.ts`
Expected: FAIL, `createChurchToolsClient` is not exported.

- [ ] **Step 3: Implement**

Write the factory, and use it in `CtAuthProvider` (remove the per-module client and cookie jar). Keep the `axiosCookieJarSupport` and `tough` exports only if anything still uses them; otherwise remove them and their dependencies from `package.json`.

- [ ] **Step 4: Run the tests**

Run: `npx vitest run && npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 5: Commit**

Message: `ChurchTools client: Login header instead of 401/whoami re-login, one client for all modules`.

---

### Task 2: Generic snapshot cache with lock and unknown marks

**Files:**
- Create: `typescript/src/core/cache/SnapshotCache.ts`
- Create: `typescript/src/core/cache/RefreshLock.ts`
- Test: `typescript/tests/core/cache/SnapshotCache.test.ts`, `typescript/tests/core/cache/RefreshLock.test.ts`

**Interfaces:**
- Produces:

```ts
export interface Snapshot<T> { createdAt: number; entries: Record<string, T>; meta: Record<string, unknown> }
export interface SnapshotLoad<T> { entries: Record<string, T>; meta?: Record<string, unknown> }

export interface SnapshotCacheOptions<T> {
  cachePath: string;                    // *.sqlite
  load: () => Promise<SnapshotLoad<T>>; // throws on any failure
  unknownTtlMs: number;                 // 900_000
  maxAgeMs: number;                     // 3_600_000
  logger: pino.Logger;
  lockWaitMs?: number;                  // default 5000
  skipRefreshOnMiss?: (name: string, snapshot: Snapshot<T> | undefined) => boolean;
  now?: () => number;                   // default Date.now
}

export class SnapshotCache<T> {
  constructor(opts: SnapshotCacheOptions<T>);
  lookup(name: string): Promise<T | undefined>; // the login path, spec 5.2
  refresh(): Promise<void>;                     // throws if load fails; old snapshot kept
  readSnapshot(): Promise<Snapshot<T> | undefined>;
}

// RefreshLock.ts
export async function withRefreshLock<R>(lockPath: string, waitMs: number, fn: () => Promise<R>):
  Promise<{ ran: true; result: R } | { ran: false }>;
// ran:false = another process held the lock; this one waited until it was released or waitMs passed
```

- Storage: keyv with `KeyvSqlite({ uri: "sqlite://" + cachePath, busyTimeout: 5000 })`. The whole snapshot is **one** key (`snapshot`), so replacing it is a single write. Unknown marks are keys `unknown:<name>` with the expiry time as value. Names are normalized (trim, lower-case) inside `lookup`.
- Lock: lock file `${cachePath}.lock`, created with `fs.open(path, "wx")` and holding the PID and time. A lock older than **60 s** is stale: remove it and take it over. Poll every 100 ms while waiting. Release it in `finally`.
- `lookup(name)` algorithm (spec 5.2 and Global Constraints):
  1. Read the snapshot. If it's missing or older than `maxAgeMs`, refresh under the lock.
     - If that refresh fails and an old snapshot exists, continue with it and log `error` with its age in minutes.
     - If no snapshot exists at all, rethrow.
  2. Name in `entries` → return the entry.
  3. Name has an unexpired unknown mark → return `undefined`.
  4. `skipRefreshOnMiss(name, snapshot)` → return `undefined`, without marking.
  5. If step 1 hasn't already refreshed in this call, refresh under the lock.
     - `ran: false` (someone else refreshed): read the new snapshot.
     - The lock wait ran out: return `undefined` **without** marking.
  6. Look again. Still missing → write the unknown mark (`now + unknownTtlMs`) and return `undefined`.
- `refresh()`: under the lock, `load()` → build `Snapshot` with `createdAt = now()` → write it → delete the unknown marks for names now in `entries`. If the lock is held by another process, wait, and on release return without loading.

- [ ] **Step 1: Write the failing tests**

Use temp-dir SQLite files and a fake clock (`now`). Each `load` is a `vi.fn` returning `{ entries: { anna: 1 } }`.

| Test | Expect |
|---|---|
| `known name: one load, then no load` | the first `lookup("Anna ")` loads once and returns 1; the second returns 1 with `load` still called once |
| `unknown name is marked for 900 s` | lookup "bob" → load called (2 total incl. initial), `undefined`; lookup again at +899 s → no load; at +901 s → load again |
| `skipRefreshOnMiss suppresses the refresh and doesn't mark` | with `skipRefreshOnMiss: n => n.startsWith("guest-")`, lookup "guest-x" → no second load, `undefined`; switch the predicate off → the next lookup loads |
| `stale snapshot triggers a refresh` | at +3601 s, lookup "anna" → load called again |
| `failed refresh on a stale snapshot keeps the old one and logs error` | at +3601 s, `load` rejects → returns 1; `logger.error` called with a message containing `60` (minutes) |
| `failed first refresh with no snapshot rethrows` | `load` rejects on the first call → `lookup` rejects |
| `failed refresh keeps the old snapshot` | `refresh()` with a rejecting `load` rejects; `readSnapshot()` still returns the previous entries |
| `refresh clears unknown marks of names now present` | mark "bob", then refresh with `{ bob: 2 }` → lookup "bob" returns 2 without another load |
| `two caches on one file: one load, both see the result` | two `SnapshotCache` instances on the same `cachePath`, the first `load` resolves after 200 ms, `Promise.all([a.lookup("anna"), b.lookup("anna")])` → both 1, loads total 1 |
| `lock wait running out returns undefined without marking` | hold the lock file manually (fresh), `lockWaitMs: 300`, lookup an unknown name on an existing snapshot → `undefined`, no unknown mark written |

`RefreshLock.test.ts`:
- `runs fn when free`;
- `second caller waits and gets ran:false`;
- `stale lock is taken over` (write a lock file with a time 61 s old → `ran: true`);
- `lock released after fn throws`.

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run tests/core/cache`
Expected: FAIL, the modules don't exist.

- [ ] **Step 3: Implement both files**

- [ ] **Step 4: Run the tests**

Run: `npx vitest run tests/core/cache && npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 5: Commit**

Message: `cache: snapshot cache with refresh lock, unknown-name marks and staleness rule`.

---

### Task 3: ct-groups snapshot loader

**Files:**
- Create: `typescript/src/core/modules/ct-groups/loadGroupsSnapshot.ts`
- Create fixtures: `typescript/tests/core/modules/ct-groups/fixtures/churchtools/persons-page1.json`, `persons-page2.json`, `group-members-71.json`, `group-members-194.json`, `ctradius-settings.json` (shaped like ChurchTools' API answers as `getAllPages`/`get` return them, i.e. the `data` arrays)
- Test: `typescript/tests/core/modules/ct-groups/loadGroupsSnapshot.test.ts`

**Interfaces:**
- Consumes: `SnapshotLoad<T>` (Task 2); `ExtensionData` (`src/ct-utils/lib/ExtensionData.ts`, `getCategoryData("settings", true)`).
- Produces:

```ts
export interface GroupsEntry { id: number; groups: number[] }
export const GUEST_PREFIX_META = "guestPrefix";
export function configuredGroupIds(config: CtGroupsConfig): number[]; // unique, from the three config places
export async function loadGroupsSnapshot(
  client: ChurchToolsClientType, usernameFieldName: string, groupIds: number[], logger: pino.Logger
): Promise<SnapshotLoad<GroupsEntry>>; // meta: { guestPrefix: string } ("" if none)
```

- Calls:
  - `client.getAllPages("/persons")`;
  - for each group, `client.getAllPages(\`/groups/${id}/members\`)`;
  - `new ExtensionData(client, "ctradius").getCategoryData("settings", true)`, then `JSON.parse(value.value).usernamePrefix`, trimmed and lower-cased.
- Rules:
  - A person without a non-empty string in `usernameFieldName` is skipped.
  - Names are trimmed and lower-cased. A name held by two person IDs is dropped and logged as a `warning` with the name (no IDs needed).
  - Zero persons (or zero usable usernames) throws.
  - A member entry needs `personId` (a number, or a string of digits) and a string `groupMemberStatus`; anything else throws `Error` naming the group ID. Only `active` counts.
  - A person with an access group gets `groups` sorted ascending. A person in no configured group still gets an entry with `groups: []`, so they are "known, no access", not unknown.
  - Guest settings: an error whose message matches ExtensionData's "not found" (module 404 or category missing) → prefix `""` and a `warning`. Any other error throws.

- [ ] **Step 1: Write the failing tests**

With a fake client `{ getAllPages: vi.fn(), get: vi.fn() }` routed by URL:
- `builds username → id and active configured groups`: persons `Anna` (id 1, cmsUserId "Anna"), `bob` (2); members of 71: `{personId: 1, groupMemberStatus: "active"}`, of 194: `{personId: "2", groupMemberStatus: "active"}` → `entries` equal `{ anna: { id: 1, groups: [71] }, bob: { id: 2, groups: [194] } }`.
- `waiting members are ignored`.
- `unrecognized member entry fails the refresh`: member `{ person: {} }` → rejects with a message containing the group ID.
- `duplicate usernames are dropped`: two persons "Eva" and "eva " → `entries.eva` undefined, `logger.warn` called.
- `zero persons fails`.
- `no configured groups makes no member calls`: `getAllPages` called only with `"/persons"`.
- `reads the guest prefix`: settings value `{"usernamePrefix":"Gast-"}` → `meta.guestPrefix === "gast-"`.
- `missing guest extension gives empty prefix`: `get("/custommodules/ctradius")` rejects with a 404-shaped error → `meta.guestPrefix === ""`, `logger.warn` called.
- `other settings errors fail the refresh`: `get` of the values rejects with a 500 → rejects.
- `configuredGroupIds deduplicates the three config places`.

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run tests/core/modules/ct-groups/loadGroupsSnapshot.test.ts`
Expected: FAIL, the module doesn't exist.

- [ ] **Step 3: Implement**

Write `loadGroupsSnapshot.ts`. To find out what ExtensionData throws for a missing module or category, read `src/ct-utils/lib/ExtensionData.ts`. Match on HTTP status `404` from the client error (`error.response?.status === 404`) or ExtensionData's `Category "settings" not found.` message.

- [ ] **Step 4: Run the tests**

Run: `npx vitest run tests/core/modules/ct-groups/loadGroupsSnapshot.test.ts && npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 5: Commit**

Message: `ct-groups: load usernames, active group assignments and the guest prefix in one snapshot`.

---

### Task 4: ct-groups uses the snapshot

**Files:**
- Modify: `typescript/src/core/modules/ct-groups/CtGroupsModule.ts` (`authorize`, `getUserdataService` → snapshot cache, add `refresh()`)
- Modify: `typescript/src/core/modules/ct-groups/CtGroupsConfigSchema.ts` (`cacheTimeout` optional; add `unknownNameSeconds` default 900, `maxSnapshotAgeSeconds` default 3600)
- Modify: `typescript/src/core/AuthModule.ts` (optional `refresh?(): Promise<void>`)
- Delete: `typescript/src/core/modules/ct-groups/CtUserdataService.ts` and `typescript/tests/core/modules/ct-groups/CtUserdataService/` (replaced)
- Test: `typescript/tests/core/modules/ct-groups/CtGroupsModule/CtGroupsModule.authorize.test.ts`, `.constructor.test.ts`

**Interfaces:**
- Consumes:
  - `SnapshotCache<GroupsEntry>` (Task 2);
  - `loadGroupsSnapshot`, `configuredGroupIds`, `GUEST_PREFIX_META` (Task 3).
- Produces:
  - `CtGroupsModule.refresh(): Promise<void>`;
  - `AuthModule.refresh?(): Promise<void>`.
  - ct-groups builds its cache with `skipRefreshOnMiss: (name, snap) => { const p = snap?.meta[GUEST_PREFIX_META]; return typeof p === "string" && p !== "" && name.startsWith(p); }`.
  - `authorize` maps a found entry to the existing `UserData { username, id, groups }` and keeps `hasGeneralWifiAccess`, `getVlan` and the password flow unchanged.

- [ ] **Step 1: Write the failing tests**

In `CtGroupsModule.authorize.test.ts`, keep the existing cases (they mock `getUserdataService`; rename the spy target to the new private getter if you rename it). Add, with a fake client and a temp cache path:
- `known user makes no ChurchTools call on the second login`: two `authorize` calls for "anna" → `getAllPages` call count unchanged after the first;
- `guest-prefixed unknown name returns null without a person refresh`;
- `refresh() loads the snapshot` (`getAllPages("/persons")` called).

In `constructor.test.ts`: `cacheTimeout present gives a warning, not an error`; `defaults unknownNameSeconds 900 and maxSnapshotAgeSeconds 3600`.

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run tests/core/modules/ct-groups`
Expected: FAIL.

- [ ] **Step 3: Implement**

Make the changes listed in Files and Interfaces, then delete `CtUserdataService` and its tests.

- [ ] **Step 4: Run the full suite**

Run: `npx vitest run && npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 5: Commit**

Message: `ct-groups: logins use the snapshot; no ChurchTools call for known users`.

---

### Task 5: ct-guests uses the snapshot

**Files:**
- Create: `typescript/src/core/modules/ct-guests/loadGuestsSnapshot.ts`
- Modify: `typescript/src/core/modules/ct-guests/CtGuestsModule.ts`, `CtGuestsConfigSchema.ts` (same config changes as Task 4)
- Delete: `typescript/src/core/modules/ct-guests/CtGuestDataService.ts`, `typescript/tests/core/modules/ct-guests/CtGuestDataService/`
- Test: `typescript/tests/core/modules/ct-guests/loadGuestsSnapshot.test.ts`, `CtGuestsModule/*.test.ts`

**Interfaces:**
- Consumes: `SnapshotCache<GuestUser>` (Task 2), `GuestUserSchema` (`GuestUser.ts`), `ExtensionData`.
- Produces:
  - `loadGuestsSnapshot(client, logger): Promise<SnapshotLoad<GuestUser>>`. It loads `getCategoryData("guests")` and parses each value with `GuestUserSchema`. An entry that fails validation fails the refresh (as today's `parseGuestUserData`). The key is the lower-cased, trimmed username. An empty guest list is valid (`{}`).
  - `CtGuestsModule.refresh()`.
  - `authorize` keeps its checks (VLAN required/allowed, requested VLAN, validity period against the current time). There's no `skipRefreshOnMiss`, so an unknown guest name refreshes once and is then marked.
  - The cache path is the module's own `cachePath`, so its marks stay separate from ct-groups'.

- [ ] **Step 1: Write the failing tests**

- `new guest is found right after a refresh triggered by the login`;
- `known guest makes no call on the second login`;
- `invalid guest entry fails the refresh and keeps the old list`;
- `validity is checked against now, not the refresh time` (a guest whose `valid.to` passes between two logins is rejected on the second).

Keep the existing authorize cases, adapting their mocks.

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run tests/core/modules/ct-guests`
Expected: FAIL.

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run the full suite**

Run: `npx vitest run && npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 5: Commit**

Message: `ct-guests: logins use the snapshot; new guests found at once`.

---

### Task 6: `refresh` command and the compose service

**Files:**
- Create: `typescript/src/refresh.ts`
- Modify: `typescript/src/index.ts` (dispatch `refresh` like `keygen`), `typescript/src/core/CtAuthProvider.ts` (add `refreshAll`)
- Modify: `docker/ct-radius-server/Dockerfile` (create `/ct-radius/cache` owned by 998:998 before the final `chown`)
- Modify: `setup/docker-compose.yml`, `setup/config.json`, `setup/config-reference.jsonc` (cache paths, new fields, no `cacheTimeout`)
- Test: `typescript/tests/refresh.test.ts`, extend `typescript/tests/index.test.ts`

**Interfaces:**
- Consumes: `AuthModule.refresh?` (Task 4).
- Produces:
  - `CtAuthProvider.refreshAll(): Promise<{ module: string; ok: boolean; error?: string }[]>`. It runs every module that has `refresh`, one after another, catches each error, and logs `info` on success and `error` on failure.
  - `runRefresh(argv: string[]): Promise<number>`. Options are `--config` (required), `--env`, `--log`. Without `--log`, the logger writes to stdout. It returns 0 if all modules succeeded, otherwise 1.
  - `index.ts`: `process.argv[2] === "refresh"` → `process.exit(await runRefresh(process.argv.slice(3)))`.
- Compose:
  - New service `ct-radius-refresh`: `image: ct-radius-server:latest`, `user: "998:998"`, `env_file: ./var.env`, the same `config.json`, `var.env` and `machine-client.pem` mounts as the main service, `restart: unless-stopped`, `entrypoint: ["/bin/sh", "-c", "while true; do node /ct-radius/dist/index.js refresh --config /ct-radius/config.json --env /ct-radius/var.env; sleep 900; done"]`.
  - Named volume `ct-radius-cache`, mounted at `/ct-radius/cache` in both services.
  - `setup/config.json` paths become `/ct-radius/cache/groups-cache.sqlite` and `/ct-radius/cache/guest-cache.sqlite`.

- [ ] **Step 1: Write the failing tests**

- `refresh.test.ts`: `returns 0 when every module refreshed`; `returns 1 and logs when a module fails`; `the other modules still run after one fails`. Mock `CtAuthProvider` or its modules.
- `index.test.ts`: `refresh dispatches without --username`; the existing authorize tests stay green.

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run tests/refresh.test.ts tests/index.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

Also make the Dockerfile and setup file changes.

- [ ] **Step 4: Verify**

Run: `npx vitest run && npx tsc --noEmit`
Expected: PASS.
Then load the shipped `setup/config.json` through both module schemas once, with dummy env values in a throwaway test, and delete it again. Expected: no errors and no `cacheTimeout` warning.

- [ ] **Step 5: Commit**

Message: `refresh command and compose service: load the snapshots every 15 minutes`.

---

### Task 7: Docs, including "How long changes take"

**Files:**
- Modify: `docs/ct-groups.md`, `docs/ct-guests.md`, `docs/setup.md`, `README.md`

- [ ] **Step 1: Write the docs**

- **`docs/ct-groups.md`:**
  - New heading "How long changes take" with the table from spec section 2, verbatim in content.
  - Replace the scattered "about 15 minutes" statements with a link to it.
  - Document the new fields, the guest-prefix rule and its consequence (a person whose username starts with the prefix waits up to 15 min), the staleness and outage behavior (old list used, `error` logged), and the known residual risk (random non-prefixed names each trigger a refresh).
  - The ct-radius ChurchTools account must be able to read the configured groups and their members.
- **`docs/ct-guests.md`:** the guest rows of the table and a link to the full table.
- **`README.md`:** one link to the table.
- **`docs/setup.md`, upgrade steps:**
  1. rebuild the image;
  2. add the `ct-radius-refresh` service and the `ct-radius-cache` volume to the existing `docker-compose.yml` (or copy the new one);
  3. change the cache paths in `config.json` to `/ct-radius/cache/…` and remove `cacheTimeout`;
  4. grant the group-reading right;
  5. `docker compose up -d`;
  6. check `docker compose logs ct-radius-refresh`.

  Old cache files may be deleted.

- [ ] **Step 2: Verify**

Run: `grep -rn "cacheTimeout\|about 15 minutes" docs setup README.md`
Expected: hits only where they explain the deprecation or link to the table.
Then run: `cd typescript && npx vitest run`
Expected: PASS.

- [ ] **Step 3: Commit**

Message: `Docs: how long changes take, refresh service, upgrade steps`.
