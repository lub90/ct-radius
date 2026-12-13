# ct-radius: fewer ChurchTools calls per login (Design)

> **Superseded in part (2026-12-06):** logins no longer refresh for an unknown name, and the unknown-name marks
> (`unknownNameSeconds`) are gone; see `docs/ct-groups.md`, "How the data is loaded". Since 2026-12-11 the ct-groups
> snapshot holds members of configured groups only.

> Status: draft for review, 2026-11-15. Branch `feature/backend-cleanup`, second part after
> [2026-11-15-backend-cleanup-design.md](2026-11-15-backend-cleanup-design.md) (section 8 listed this as the owner's
> follow-up). Part one is built: FreeRADIUS runs ct-radius once per login behind a 15-minute answer cache, and
> passwords come from the ct-pass-store backend.

## 1. Intent and why

Logins should stay well under the ~2 seconds after which some phones give up, also when FreeRADIUS' answer cache
misses. Today a miss in ct-radius can cost many ChurchTools calls, all made while the phone waits:

| Step (today, from the code) | ChurchTools calls |
| --- | --- |
| Client login per module that calls ChurchTools (`401`, `whoami?login_token`, retry) | +2 per module |
| ct-groups user cache older than 60 s: **all persons** (`getAllPages /persons`); the cache is cleared and rewritten, so every person's groups are gone | ~N/100 |
| Groups of the person logging in (`/persons/{id}/groups`) | 1 |
| Unknown username (every guest, every typo): all persons again, **every time** (nothing is remembered) | ~N/100 |
| ct-guests, cache older than 60 s: module, categories, values | 3 |

ChurchTools allows about 600 requests per minute **per IP address**, shared by the whole site
(`../ct-pass-store/specs/ct-extension-info.md` section 7).

After this change a typical login that misses FreeRADIUS' cache makes **no ChurchTools call of its own**; only the
backend call remains. The data a login needs is loaded ahead of time by a job.

## 2. What the owner decided

- **A refresh job every 15 minutes** reloads the username → person ID list **and** the group assignments, and the
  guest list. Logins use the latest list.
- **A login reloads the full list only when the username isn't in it.** A name that still isn't found (typo, unknown
  guest) is remembered as unknown for **15 minutes**, so retries don't load ChurchTools.
- **The job runs as its own service in `docker-compose.yml`** (option 1 of three, see section 6).
- **Both caches stay as they are:** the job every 15 minutes, FreeRADIUS' answer cache 15 minutes (part one,
  unchanged).

Resulting delays, accepted by the owner:

| Change | Takes effect |
| --- | --- |
| Password set for the first time | immediately |
| Password changed, new one used | immediately (FreeRADIUS' retry path, part one) |
| Old password after a change | up to 15 min, unless the new one is used first |
| New person in ChurchTools / new guest | immediately (unknown name → reload) |
| Removed from a WiFi or VLAN group | up to ~30 min (job 15 + FreeRADIUS 15) |
| Person deleted or archived | up to ~25 min (backend check 10 + FreeRADIUS 15) |

## 3. Goals, non-goals, anti-goals

**Goals**

1. A login whose username is in the list makes **0 ChurchTools calls** in ct-radius (ct-groups and ct-guests).
2. The full person list is loaded only by the job, by a login with a username not in the list, or when the list is
   too old (5.4).
3. Group assignments come from the job's list; no per-login group call.
4. No `401`/`whoami` round trip: requests carry the login token directly.
5. Unknown names are remembered for 15 minutes.

**Non-goals**

- Changing FreeRADIUS' configs or the 15-minute answer cache.
- Changing the backend client (part one).
- A long-running ct-radius service for logins.
- Shrinking Node's start-up (`churchtools-client`, `zod`); possible later.

**Anti-goals** (failure even if it works)

- A failed or partial refresh that empties or shrinks the list, so everyone is suddenly rejected. A refresh replaces
  the list **only after everything loaded**; otherwise the old list stays.
- A login with a known username loading the full person list.
- Unknown names (typos, scanners trying usernames) loading ChurchTools on every attempt.
- Login latency depending on whether the job happens to run.
- Tests against a live ChurchTools instance (local and mocked only; live tests later, only against jeremia, only when
  the owner asks).

## 4. Constraints

- ct-radius stays one Node process per login, started by FreeRADIUS (part one). The job is a separate process.
- The FreeRADIUS call line and ct-radius' stdout contract stay unchanged.
- Both containers use the same image and the same cache files (SQLite via `keyv`/`@keyv/sqlite`, already used).
- FreeRADIUS runs ct-radius as user `freerad` (uid/gid 998, see `docker/ct-radius-server/Dockerfile`); the cache
  files must be readable and writable by it, and by the job.
- ChurchTools facts this relies on (`../ct-pass-store/specs/ct-extension-info.md`):
  - `Authorization: Login <token>` works without a session cookie.
  - `GET /groups/{id}/members` lists a group's members, **including `waiting` ones** (filter for `active`); archived
    persons are left out by ChurchTools itself.
  - `GET /persons/{id}/groups` returns group IDs as strings in `group.domainIdentifier` (today's code converts them;
    the members endpoint's shape must be checked the same way).
  - *(Designer's call:)* the members endpoint's answer shape is taken from ChurchTools' published API documentation
    and pinned in test fixtures; the first live test against jeremia (owner-triggered) confirms it. The parser rejects
    an answer it doesn't recognize (refresh fails, old snapshot stays) rather than guessing.
  - *(Designer's call:)* no configured groups (empty `wifiAccessGroups`, no VLAN assignments) → no member calls. Today
    an empty `wifiAccessGroups` grants nobody access (`hasGeneralWifiAccess` checks membership in an empty list);
    that stays.
  - About 600 requests per minute per IP.
- The ct-radius ChurchTools account must be able to read the configured groups and their members. *(To be stated in
  the setup docs; today it needs to read every person and their groups.)*

## 5. Design

### 5.1 The snapshot (ct-groups)

One record set in the ct-groups SQLite cache, written by a refresh:

- `username → person ID` for every person with a username (field from `usernameFieldName`, trimmed, lower-cased as
  ct-radius already lower-cases the login name).
- `person ID → group IDs`, **only** for the groups ct-groups cares about: `wifiAccessGroups`,
  `vlanMapping.assignments[].group`, `vlanMapping.assignmentsIfRequested[].group`. Only `active` members count.
- The time the refresh finished.
- **Unknown names:** `username → "unknown" until <time>` (15 minutes), separate from the snapshot.

A refresh **replaces** the snapshot in one transaction, only after the person list and all group member lists loaded
successfully. Any error leaves the old snapshot in place and is logged.

ct-groups' authorize logic (`hasGeneralWifiAccess`, `getVlan`) stays as it is; it gets the user's groups from the
snapshot instead of `/persons/{id}/groups`.

### 5.2 Login path (ct-groups)

1. Username in the snapshot → use its person ID and groups. **No ChurchTools call.**
2. Username marked unknown and the mark hasn't expired → not found (`null`, next module). **No ChurchTools call.**
3. **Guest prefix (owner's decision):** a name that starts with the guest prefix (`usernamePrefix` from the `ctradius`
   extension's settings, compared lower-cased) never triggers a person refresh. It counts as not found for ct-groups
   (next module: ct-guests) until the job's next run. A real person whose username happens to start with the prefix
   (rare, accidental) waits up to 15 minutes for their first login.
4. Otherwise → run the refresh (5.3), then look again. Still not found → mark unknown for 15 minutes, return not found.
5. Snapshot older than **60 minutes** (the job isn't working) → try a refresh before using it. If that refresh fails
   (e.g. ChurchTools unreachable), **keep using the old snapshot** (owner's decision: WiFi keeps working during an
   outage) and log an `error` on every such login, naming the snapshot's age. People removed during the outage keep
   access until a refresh succeeds.

**Known residual risk:** names without the guest prefix that aren't in the list (typos, a scanner trying random
usernames) each trigger one refresh, once per name per 15 minutes. The owner declined a global minimum gap between
refreshes. Attempts come only through the site's access points and each reject waits FreeRADIUS' `reject_delay`
(~1 s).

The password still comes from the backend (part one).

### 5.3 Refresh (shared by the job and the login path)

- ChurchTools calls: `getAllPages /persons` (~N/100), then `/groups/{id}/members` for each configured group (paged
  if the API pages it).
- **One refresh at a time:** a lock (e.g. a lock file next to the cache, or a SQLite row with an expiry). A process
  that finds a refresh running waits for it (bounded, e.g. up to 5 s) and then reads the new snapshot instead of
  starting its own. If the wait runs out, the login uses whatever snapshot exists, or returns not found for an unknown
  name without marking it unknown. *(Lock mechanism and wait time are the builder's call; the behavior isn't.)*
- After a successful refresh, unknown marks for names that are now in the snapshot are removed.

### 5.4 ct-guests

The same pattern for the guest list (`ctradius` extension, category `guests`):

- The job reloads the guest list every 15 minutes (replaces it only on success).
- *(Designer's call, refined while planning:)* the guest prefix for 5.2 step 3 is loaded by the **ct-groups**
  refresh itself from the `ctradius` extension's `settings` value and stored with the ct-groups snapshot, because
  ct-groups doesn't know ct-guests' cache. If the extension or its `settings` category doesn't exist, the prefix is
  empty (no guest rule) and a `warning` is logged; any other error fails the refresh.
- A login with a guest name in the list → no ChurchTools call. A name not in the list and not marked unknown → reload
  the guest list once, then mark unknown for 15 minutes if still missing. So a freshly printed guest works at once.
- Same 60-minute staleness rule, including "keep using the old list and log an error" when the refresh fails.
- Guest validity (`valid.from`/`valid.to`) is still checked per login against the current time.

Unknown marks of ct-groups and ct-guests are separate: a guest name is "unknown" to ct-groups, and must not stop
ct-guests from finding it. The module order (`ct-groups`, then `ct-guests`) stays.

### 5.5 The `refresh` command and the compose service

- New CLI command `node dist/index.js refresh --config … --env … [--log …]`: runs the refresh of every enabled module
  once and exits (0 on success, non-zero if any module failed). Dispatched before the existing parser, like `keygen`.
  The authorize call stays unchanged.
- New service in `setup/docker-compose.yml`, e.g. `ct-radius-refresh`: same image, same `config.json`/`var.env`
  mounts, runs the command every **900 s** in a loop (a small shell loop or a node loop; builder's call),
  `restart: unless-stopped`, running as uid/gid 998.
- Both services mount a shared named volume for the cache files (e.g. `ct-radius-cache` at `/ct-radius/cache`).
  `pathToCacheFile` and `cachePath` in `setup/config.json` move there. *(Designer's call:)* the Dockerfile creates
  `/ct-radius/cache` owned by 998:998, so a fresh named volume inherits that owner. Old cache files at the previous
  paths are not migrated; the first refresh after the upgrade rebuilds everything.
- The job logs to its own file or stdout (builder's call) so `docker compose logs ct-radius-refresh` shows failures.

### 5.6 ChurchTools client

- Send `Authorization: Login <token>` on every request instead of relying on the `401` → `whoami` re-login. Drop the
  cookie jar if it's no longer needed.
- Keep `X-OnlyAuthenticated: 1` behavior (a failed login must be `401`, never anonymous empty data).

### 5.7 Configuration

- `cacheTimeout` in ct-groups and ct-guests loses its meaning. Replace or reinterpret it (builder's call), with
  defaults: unknown-name mark **900 s**, maximum snapshot age **3600 s**. The job interval lives in the compose file.
- Old configs keep loading; an obsolete field gives a warning, not a startup error.

### 5.8 Docs and upgrade

Update `docs/ct-groups.md`, `docs/ct-guests.md`, `docs/setup.md`, `setup/config.json`, `setup/config-reference.jsonc`,
`setup/docker-compose.yml`. The upgrade steps add: the new service and the volume to the existing compose file, the
moved cache paths, the group-reading right for the ct-radius account, and `docker compose up -d`.

**The delay table from section 2 goes into the user docs** (owner's request): the full table under its own heading
(e.g. "How long changes take") in `docs/ct-groups.md`, the guest rows in `docs/ct-guests.md` with a link to the full
table, and a link from `README.md`. It replaces the scattered "about 15 minutes" statements, so there's one place that
says how long each change takes to apply.

## 6. Approaches considered

**Where the job runs**

| Option | Trade-off |
| --- | --- |
| **Own service in `docker-compose.yml`** (picked) | Docker restarts it and shows its logs; FreeRADIUS untouched. Costs a service and a volume; existing installs must add both |
| Cron inside the FreeRADIUS container | One container, no volume; but cron dying goes unnoticed and the image needs `cron` |
| Cron on the host with `docker exec` | No image change; but setup outside the container, easy to forget |

**Where group assignments come from**

| Option | Trade-off |
| --- | --- |
| **From the job** (`/groups/{id}/members` per configured group) (picked) | 0 ChurchTools calls per login; group removal up to ~30 min |
| Live per login (`/persons/{id}/groups`) | 15 min for group removal; 1 call per login |

**When a login reloads the person list**

| Option | Trade-off |
| --- | --- |
| **Only when the name isn't in the list** (picked), plus the job | Known users never wait for it; unknown names cost one reload per 15 min |
| Owner's first idea: list valid 60 s, reload only usernames, keep groups | Fixes the wiped groups, but the full download stays on a login about once a minute |
| Old list used, reload in the background after the answer | No login waits, but a second process per login; superseded by the job |

**Stacked caches.** Dropping FreeRADIUS' answer cache would bring group removal down to the job interval and kill old
passwords immediately, but every handover would cost ~0.5–1 s (Node start + backend). The owner kept both.

## 7. Testing

Local and mocked only.

- Snapshot building: persons with/without username, lower-casing, `active` vs `waiting` members, string group IDs,
  groups not configured are ignored, paging.
- Refresh all-or-nothing: a failing person page or group call leaves the old snapshot; an empty person list from a
  broken answer doesn't wipe it (decide: treat "zero persons" as an error).
- Login path: known name → no client call (assert the mocked client isn't called); unknown → one refresh then unknown
  mark; marked unknown → no call within 15 min, a call after; a name with the guest prefix → no person refresh, not
  found for ct-groups; snapshot older than 60 min → refresh; refresh failing on a stale snapshot → old snapshot used
  and an `error` logged.
- Concurrency: two processes refreshing at once → one does the ChurchTools work, the other reads the result (can be
  simulated with two service instances on the same SQLite file).
- ct-guests: same cases; a new guest found right after a reload; ct-groups' unknown mark doesn't affect ct-guests.
- `refresh` command: exit codes; authorize call unchanged.
- Client: requests carry `Authorization: Login …`; no `whoami` call.

## 8. Left to the builder

Lock mechanism and wait time; SQLite layout (tables/keys) for snapshot and unknown marks; how `cacheTimeout` is
replaced; the loop implementation in the compose service; log destination of the job; exact config field names; how
much of the existing `CtUserdataService` and `CtGuestDataService` is rewritten versus adapted.
