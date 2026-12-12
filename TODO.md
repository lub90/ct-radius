# TODO

Open work on `feature/backend-cleanup`. Work stays on this branch; `main` is merged much later, once everything here
works. Last updated 2026-12-11.

## Security

- [x] **Token leak, full sweep** (done): server and extension swept, inventory in `docs/security/leak-sweep.md`, guard
  tests in `typescript/tests/guards/` and `extension/tests/guards/`; snapshot and generated secret files are owner-only.
- [x] **Server and extension on ct-utils v0.1.1** (done): `github:lub90/ct-utils#v0.1.1` over https, client from
  `createClient`, settings and guests through `createCtApi`; the `typescript/src/ct-utils/` subtree copy is gone.
- [x] **ct-utils leak gaps, fixed upstream in v0.1.1** (done): `createClient` now removes the request body, the
  `Authorization`, `CSRF-Token` and `Cookie` headers, `request`, `cause` and `event` from every rejected request, with
  or without a login token. ct-radius' own workarounds (`dropCause` in the server, `safeClient.ts` in the extension)
  are gone; the guard tests stay.
- [ ] **ct-pass-store: move its extension to ct-utils `#v0.1.1`** (handed to the ct-pass-store project; its lockfile
  still resolves ct-utils over `git+ssh`).

## CI on GitHub

- [x] **All three workflows green** (2026-11-27, `4f8e030`/`615762d`): `npm ci` failed on the runner (npm 11.19.1)
  because `@emnapi/core`/`@emnapi/runtime` were missing from the lockfiles (fixed by the regenerated lockfiles); the
  extension job type-checked `.vue` files with `tsc` (now `npm run typecheck`, vue-tsc); gitleaks 8.30.1 honours the
  allowlists and flagged five test lines (invented values, key file paths), now allowed by exact path and line.

## Real-world checks

- [x] **Build the Docker image**: one `docker/Dockerfile`, built for amd64 and arm64 in CI (`docker.yml`, arm64 under
  QEMU), including the ct-utils git dependency, with a smoke test (`docker/smoke-test.sh`). The old images
  `ct-radius-base` and `ct-radius-server` and their build scripts are gone.
- [x] **`docker compose up` with local fakes** (2026-12-05, by hand, not a committed test): the operator folder from
  `generate-necessary-files.sh`, the generated `docker-compose.yml` (plus a test-only override: host network, the
  fakes' CA), both services. Verified: the refresh service loads both modules; PEAP/MSCHAPv2 logins via `eapol_test`
  (member with VLAN 42, member without VLAN, valid guest with VLAN 40; wrong password, expired guest, guest with a
  forbidden VLAN, unknown name rejected); the second login of a user comes from FreeRADIUS' answer cache (21 ms); a
  refresh as root (`docker exec` without `-u`) on an empty cache leaves both snapshots `freerad:freerad 600` and
  logins keep working; no test secret or NT hash in any log; `docker compose stop` takes 1 s.
- [x] **Own CA for ChurchTools or the backend**: decided 2026-12-05: publicly trusted certificates only, documented
  in `docs/setup.md`; own-CA support is GitHub issue #1 (low priority). FreeRADIUS starts ct-radius with an almost
  empty environment, so `NODE_EXTRA_CA_CERTS` reaches the refresh service but not the logins.
- [x] **`docker compose up -d` as a `docker` group member fails after `set-permissions.sh`** (compose reads
  `var.env`, then `root:998 640`, as the calling user): kept as is, `docs/setup.md` now says `sudo docker compose ...`.
- [x] **gid 998 on the host** (on Ubuntu `systemd-network`): decided 2026-12-05, the service user is now uid/gid
  65998, outside the system (100-999), user (1000-60000) and systemd (60001-65535) ranges and below the
  rootless-container ranges in `/etc/subgid` (from 100000). `set-permissions.sh` warns if the host has a group with
  that id. Same day: the secrets file `var.env` is now `.env` (Compose's default name; template `setup/env.example`).
  Upgrade steps in `docs/setup.md`.
- [x] Minor, from the same run: container names are now `${CT_RADIUS_SERVER_CONTAINER:-ct-radius-server}` and
  `${CT_RADIUS_REFRESH_CONTAINER:-ct-radius-refresh}` (set in `.env`), the docs use
  `docker compose exec` with service names; `setup/config.json` and `setup/config-reference.jsonc` are no longer
  executable.
- [ ] **Finish the Docker image**: a real build on a Raspberry Pi (CI only emulates arm64).
- [x] Walk through `docs/setup.md` (fresh install and upgrade) against the built image, with the local fakes
  (2026-12-06, by hand): fresh install and the upgrade from 28b9f2c (`var.env`, gid 998) work as written; PEAP logins
  (members, guest; wrong password, expired guest, unknown name rejected). Doc and script fixes from it are in.
- [x] Healthcheck of `ct-radius-refresh` (2026-12-11, spec `docs/superpowers/specs/2026-12-11-refresh-healthcheck-design.md`):
  `health` command, unhealthy when a list is missing, made for another config or older than 45 minutes; every 5 min,
  5 min start period. Notifications and an automatic restart: issue #4.
- [x] CI logs in against the shipped compose setup (issue #2, 2026-12-07): `docker/compose-login-test.sh`, job
  `compose-login` in `docker.yml`. Checked once by breaking it on purpose: mode 600 from `set-permissions.sh` (FreeRADIUS
  does not start) and uid 998 for `ct-radius-refresh` (refresh check fails).
- [x] `setup/clients.conf` template (2026-12-07): the three Docker-gateway clients (one of them `172.0.0.1`, a typo)
  are replaced by one placeholder for an access point (`192.168.1.10`). Still to check with the real access points
  (item below): FreeRADIUS sees the access point's own address behind the published UDP ports (bridge network).
- [ ] Later: prebuilt images. GitHub Actions builds `ct-radius-server` for amd64 and arm64 and publishes it to the
  GitHub Container Registry, so operators only `docker compose pull` instead of cloning and building. Open: version
  tags, which tags are public, the update flow in `docs/setup.md`. Decided 2026-12-05: operators build themselves
  for now; the Dockerfile is kept ready for this.
- [ ] Real phones and access points: logins with and without FreeRADIUS' answer cache, VLAN assignment, guests, and
  which source address FreeRADIUS sees for an access point (its `clients.conf` entry).
- [x] Measure a login on a cache miss and a full refresh against the real instance (2026-12-06,
  `CT_CONTRACT_TIMING=1 npm run test:contract -- --silent=false`, backend = ct-pass-store's local sandbox): full
  refresh 2.9-3.4 s (645 persons, 14 ChurchTools requests); login without backend call ~0.5 s (node 30 ms, imports
  ~245 ms, config+snapshot ~30 ms, ~210 ms log flush after the answer); member login 0.9-3.4 s, of it the sandbox
  request 0.3-2.2 s. The first guest login reloaded ct-groups because the test guest's name has no guest prefix
  (test setup; a prefixed name skips the reload, unit-tested). The deployed backend's latency is still unmeasured (item below).
- [x] Faster logins, step 1 (2026-12-06): the login log writes synchronously instead of through a `pino.transport`
  worker. A login process (config error case, built CLI) went from ~540 ms to ~295 ms.
- [ ] Faster logins, step 2: imports take ~245 ms per login (lazy imports, a bundle or `NODE_COMPILE_CACHE`); measure
  first.
- [x] No refresh for unknown names (decided 2026-12-06 by the owner): a login never loads ChurchTools for a name it
  doesn't know (anyone in WiFi range could send random names, each costing a full refresh of 14 requests). Logins
  refresh only without a snapshot, for a stale one (`maxSnapshotAgeSeconds`) or after a config change. New
  people/guests and changed usernames wait for the refresh service (up to 15 min) or `setup/refresh-now.sh`
  (copied into the container folder). The unknown marks and `unknownNameSeconds` are gone (still accepted, with a
  warning). With that, ct-groups no longer reads the guest prefix: it needs no ctradius extension and no rights on
  it without guests, and a refresh makes 3 requests fewer (14 → 11).
- [ ] Refresh button in the ctradius extension (an admin without server access triggers a refresh; e.g. the
  extension stores a request time, the refresh service checks it about every minute): GitHub issue #3, low priority.
- [ ] Fewer ChurchTools calls (with the owner's to-do): `/persons` pages are fetched one after another.
- [ ] **Go-live blocker:** one run against the deployed ct-pass-store backend of the test instance (allowed
  2026-12-11; never the production instance). So far only its local sandbox; the backend's latency feeds into the login time budget.
- [x] The service user right "view" on the ct-radius extension is in `docs/setup.md` as a requirement, also without
  guests (2026-12-05). Superseded 2026-12-06: only needed with guests (see "No refresh for unknown names").
- [x] Measured on jeremia (2026-12-06, the service user's own ctradius grants removed for the run and restored,
  verified): without `view`, `GET /custommodules/ctradius` answers **401** with ChurchTools' message naming the right
  (not 403), `/custommodules` just omits the module, but categories and values stay readable by module ID with the
  category rights. Without the category rights too, the categories list is empty and values answer 401 naming
  `view custom data`. The refresh fails at the module step, and the log line carries ChurchTools' message;
  `docs/setup.md` says that a 401 there means a missing right. (ct-utils' docs say 403 for values: worth a note there.)
- [x] Migration from the version on `main`: no migration tooling needed (decided 2026-12-06 by the owner); `docs/setup.md`
  keeps one ordered upgrade checklist for installations of that version.
- [x] `ct-groups` without the ctradius extension: no longer needs it (2026-12-06, follows from the item "No refresh
  for unknown names").

## Review

- [x] **Architecture and documentation review** of the whole branch (2026-12-11, three independent reviewers:
  healthcheck, architecture, documentation). Fixed: a failing log write turned logins into Rejects (disk full);
  ct-groups kept every ChurchTools person, so a non-member shadowed a guest of the same name; a failed cleanup failed a
  successful refresh; FreeRADIUS accounting wrote unrotated files; the documentation findings (upgrade checklist,
  README claims and roadmap, prerequisites, device configuration, certificate lifetime, log rotation and more). The
  proposals that change design or operator behaviour are below, for the owner.
- [x] Specs under `docs/superpowers/specs/` are historical records of what was decided when; the parts that were
  superseded later say so at their top.

## Decisions before production (from the architecture review, for the owner)

Each item: the finding, the options, a recommendation. Nothing here is implemented yet.

- [ ] **Memory per login on a Raspberry Pi** (GitHub issue #9). Every login is its own Node process (~90 MB RSS); FreeRADIUS' stock
  thread pool allows up to 32 at once (~2.8 GB), and FreeRADIUS' answer cache is empty after a restart, so an access
  point reboot can start dozens at once. Options: (a) a `thread pool` override with `max_servers` 6-8 in the image,
  measured on a Pi; (b) later a resident Node service in the server container (FreeRADIUS `rest` module to
  localhost), which also removes ~245 ms of imports per login. Recommendation: (a) with the Pi build; (b) instead of
  "Faster logins, step 2".
- [x] **The refresh service gets every secret** (done 2026-12-11, issue #5): the passphrases are checked at the first
  member login, `credentials.apiToken` is gone, `ct-radius-refresh` gets only `CT_SERVER_URL`/`CT_API_TOKEN` (compose
  interpolation) and no key, no `.env`; the container test checks it.
- [x] **A cache path outside `/ct-radius/cache/` only warns** (done 2026-12-11, issue #5): an error in `refresh` and
  `health` when `/ct-radius/cache` exists (in the container), a warning elsewhere.
- [ ] **Drop the login-path refresh** (GitHub issue #8). Since logins never refresh for unknown names, the refresh service owns
  freshness. Logins would only read: a stale snapshot is used and logged, a missing one rejects. Removes
  `LoginRefreshLimits`, half of `SnapshotCache`, the lock handling in logins and the ChurchTools token from the
  network-facing container. Cost: after a config change, logins wait for the next refresh (or `refresh-now.sh`).
  Recommendation: yes, together with the secrets split.
- [ ] **Login time budget vs the backend call.** Worst case ~0.3 s start + 6 s refresh + 3 s backend is close to
  FreeRADIUS' 10 s kill and past typical access point timeouts. Solved by dropping the login-path refresh; otherwise
  give the refresh budget 6 s minus the backend timeout.
- [ ] **Config typos are ignored** (GitHub issue #10). Unknown keys are dropped silently (`vlanMaping` would drop every VLAN assignment).
  Option: strict schemas with the deprecated keys listed, and a warning for a module block not listed in `modules`.
  Recommendation: do it; it can reject configs that work today, so with a release note.
- [ ] **One structured line per login** (GitHub issue #11) (`user`, `module`, `decision`, `vlan`) instead of "Forwarded response to user
  X"; guest errors are logged twice today.
- [x] Dead code removed (2026-12-12): `AcceptResponse` and `AuthType` (ct-radius never answers with
  `Auth-Type := Accept`), `UserData.ts` (its `username` was never read; the snapshot's `GroupsEntry` is used), the unused
  logger of `CtPasswordService`, and the client/logger checks in both module constructors (the types guarantee them).
- [ ] **Smaller code cleanups:** the config key `backendConfig` means ChurchTools while "backend" means ct-pass-store
  everywhere else; `Config.ts` uses `in` on parsed JSON without checking it is an object; the decryption passphrase is
  trimmed, the machine-key passphrase not; `isEncryptedPrivateKey` calls any unparsable file "encrypted"; three logger factories; username
  normalisation in five places; a removal date for `cacheTimeout`/`unknownNameSeconds`.
- [ ] **Tag the versions at the merge:** server `v1.1.0` and `extension-v1.0.0` (docs name these versions; no tag
  exists yet).

## Tests and tooling (smaller)

- [x] Contract run on the current ct-pass-store (2026-12-11, issue #6): the lock moved from `d6068e9` (2026-11-16) to
  `f176992`, the head of ct-pass-store's `feature/backend-cleanup` (282 commits later, machine client usage and HTTP
  middleware changed). `npm run test:contract` passes, also with `CT_CONTRACT_TIMING=1` (22 passed); the parity copies
  still match. Timings against the local sandbox: full refresh 2.4-3.0 s (11 ChurchTools requests), member login
  median 662 ms (backend request median 308 ms), login without backend call ~300 ms. One first run had the backend's
  probe answer `502 upstream-unavailable` (the test instance, transient); the next two runs passed.
- [ ] Re-pin `typescript/tests/contract/ct-pass-store.lock` once ct-pass-store merges `feature/backend-cleanup` (the
  pinned commit is that branch's head; a deleted branch would leave it reachable only while the clone keeps it).
- [ ] Small points from the final review of issues #5/#6 (2026-12-11): compose `${CT_API_TOKEN:?...}` so a missing
  value stops `docker compose up` (today: a warning, then the refresh fails); a note that `.env` values with `$` need
  single quotes (true for `env_file` too); the old `refresh-now.sh` error could say "copy the new script"; a missing
  passphrase logs one error per member login.
- [ ] Contract run: the measurements (refresh duration, person count, bad-token answer) are not shown in the output.
- [ ] Contract run: vitest waits 10 s before exiting after network calls ("close timed out").
- [ ] Better way to share ct-pass-store's sandbox than the lock file + `git archive` copy
  (`typescript/tests/contract/ct-pass-store.lock`).
- [ ] Minor points from the contract-run review:
  - `redact.ts`: the `Login`/`Bearer` pattern also replaces ordinary prose.
  - `setup.ts`: `secretsOf` doesn't include the fixture passwords.
  - `contract.sh`: `composer install --quiet` hides why it failed.
  - `npm test` walks the composer tree under `tests/contract/.cache/`.
  - The vendor check doesn't use the cache's completeness marker.
  - `sandbox.ts`: race between picking a free port and starting PHP.
  - `sandbox.ts`: `routedFetch` drops the headers of a `Request` object.
  - `docs/testing.md`: say how a relative `CT_PASS_STORE_DIR` is resolved.
- [ ] `typescript/package.json`: the `tar` override (now `^8.1.3`, since 2026-12-05: every high advisory needs >= 8.0.2;
  only node-gyp under sqlite3 uses it) is temporary; drop it when `@keyv/sqlite` 6 is adopted.
- [ ] Remaining npm advisories (2026-12-05): 2 low and 8 moderate in `typescript/`, moderate glob/minimatch in `extension/`
  (via `@vue/test-utils`); none high, so CI passes.

## Housekeeping

- [ ] Two old stashes (January 2026) on `feature/convertToTypescript`: look at them, then drop or keep.
- [ ] Branches `feature/ct-guests`, `feature/vpn`, `feature/convertToTypescript`: still needed?
- [ ] Pushed history still holds an absolute home path (commits `879d804`, `b75565f`); rewriting it is the owner's call.
- [x] The stale prompt file `commands` at the root is deleted (it described an old ct-guests design).
- [ ] Later: merge into `main`.
