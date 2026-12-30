# Testing

ct-radius has several test layers. Most layers that need no credentials run in CI when files they depend on
change ([Required checks](#required-checks)); the rest is run by hand.

## The layers

| Layer | What it proves | Command | Where |
| --- | --- | --- | --- |
| Unit, fake contract, parity, guards, e2e launcher, ct-utils | the TypeScript code against fakes of ChurchTools and the ct-pass-store backend; both HTTPS clients refuse untrusted certificates (`tests/core/tlsTrust.test.ts`) | `cd typescript && npm test -- --run` | CI |
| Typecheck, lint and build | `typescript/` compiles; ESLint (recommended rules of ESLint and typescript-eslint, no `any` in `src/`, `eslint.config.js`) finds nothing | `npx tsc --noEmit`, `npm run lint`, `npm run build` | CI |
| FreeRADIUS exec contract | FreeRADIUS calls ct-radius once per cache miss, caches answers, sets the VLAN and session attributes, limits failed logins, writes one line with the result of each login (38 scenarios, about a minute) | `bash freeradius-configs/tests/run-eap-tests.sh` | CI |
| FreeRADIUS end to end | the login path with the real build of ct-radius against local fakes (14 scenarios, every ct-radius run under 8 s, no secret in any log, snapshot files owner-only) | `bash freeradius-configs/tests/run-eap-tests.sh --real` | CI |
| Extension | ESLint finds nothing, typecheck, rule tests, view tests under jsdom, build and build check | `cd extension && npm run check` (`vue-tsc --noEmit`; CI first runs `npm ci` in `extension/` and `typescript/`) | CI |
| Extension browser tests | the views in Chromium at desktop and phone width; demo mode with invented data, so no ChurchTools instance is needed | `cd extension && npm run test:browser` (once before: `npx playwright install chromium`) | by hand only |
| Docker image | the image builds for amd64 and arm64, has the pinned Node, FreeRADIUS 3.2, uid 65998, a working `keygen`; the build context holds only the allowlisted files | `docker/check-build-context.sh`, `setup/build-docker.sh`, `docker/smoke-test.sh ct-radius-server:latest` | CI (`docker.yml`) |
| Compose setup | the shipped setup as `docs/setup.md` builds it (`generate-necessary-files.sh`, `keygen` in the image, `set-permissions.sh`, `docker compose up`): a member with VLAN and a guest log in, a wrong password and an unknown user are rejected, an accounting request gets an Accounting-Response and leaves no `radacct` files, `ct-radius-refresh` writes both snapshots (uid 65998, owner-only) and has no key, no `.env` and no passphrase (only `CT_SERVER_URL` and `CT_API_TOKEN`), its healthcheck turns healthy, unhealthy when the lists age with ChurchTools down (a manual refresh fails), healthy again after `refresh-now.sh`; no secret in `radius.log`, `authorize.log`, the container logs or the healthcheck and refresh output; the start check of `ct-radius-server` logged its OK line; the installed log rotation, run with the real `logrotate`, keeps the old lines and logins go on into the emptied logs | `docker/compose-login-test.sh` | CI (`docker.yml`, amd64) |
| Secret scan | gitleaks over the whole history | `gitleaks git --config .gitleaks.toml --redact` | CI, and the pre-commit hook |
| Privacy check | no private host or test person's name in a commit | `node scripts/check-private.mjs --staged` | the pre-commit hook; CI runs only its built-in pattern |
| Tests of `scripts/` | the lockfile check, the privacy check, the contract config reader, and which checks a pull request needs (also the workflow files themselves) | `node --test scripts/*.test.mjs` | CI (`secrets.yml`) |
| Contract run | the same client code against a real ChurchTools instance with a local ct-pass-store backend | `cd typescript && npm run test:contract` | by hand only |

The guards in `typescript/tests/guards/` (run with the unit tests) pin the results of the leak sweep: which secret can
reach which log, error, output or file, and why it doesn't. The extension has its own guards in
`extension/tests/guards/` (client, views, console, bundle); they run with `npm test` there. The inventory is in
[docs/security/leak-sweep.md](./security/leak-sweep.md).

The workflows are `.github/workflows/ct-radius.yml` (typescript, freeradius-configs, setup, the guest part of the
extension), `extension.yml` (extension), `docker.yml` (image build for amd64 and arm64 plus `docker/smoke-test.sh`, and the compose setup on amd64; the FreeRADIUS tests above replace the exec command, the compose setup only adds the CA variable to it) and `secrets.yml` (every push and pull request).

## Required checks

The ruleset on `main` and `develop` lets a pull request merge only when its required checks are green:

| Check | Job |
| --- | --- |
| `secret scan (gitleaks)`, `privacy check` | the two jobs of `secrets.yml` |
| `ct-radius ok`, `docker ok`, `extension ok` | the closing job of `ct-radius.yml`, `docker.yml` and `extension.yml` |

A required check that never starts blocks the pull request, so these three workflows start on every pull request and
decide themselves whether their checks are needed. The job `changes` runs `scripts/ci-needed.mjs`, which compares the
files the pull request changes with the `paths:` list under `push:` in the same workflow: one match, and the checks
run. Anything unclear is an error, never "not needed". The closing job is green when all checks passed, or when they
weren't needed and all were skipped; otherwise it is red.

- **The list must be complete.** A test or build step that reads a file outside its workflow's list needs the list
  extended, or a pull request that breaks it is not tested. Only literal paths and `folder/**` are allowed.
- **A new job** in one of the three workflows goes into the closing job too (`needs`, `env` and the `case` line);
  `scripts/ci-needed.test.mjs` fails otherwise.
- **Renaming a required check** means renaming it in the ruleset too, or every pull request waits for the old name.
- Don't make the check jobs themselves (`image (amd64, arm64)`, …) required: make only the closing jobs required.
- In the ruleset, each check has GitHub Actions as its source, so no other app and no status set by hand can report it.

## The pre-commit hook

Once per clone:

    bash scripts/install-hooks.sh

The hook runs gitleaks (8.25 or newer, because `.gitleaks.toml` uses `[[allowlists]]`; CI pins 8.30.1) on the staged
changes and `scripts/check-private.mjs --staged`. The private terms come from files outside this repository
(`CT_PASS_STORE_DIR`, default `../ct-pass-store`, or `CT_PRIVATE_TERMS`) and are never printed. A new invented test
key or password needs its own entry in `.gitleaks.toml`.

In CI the privacy check has no private sources and runs only its built-in pattern (any `*.church.tools` host except
`xyz`, `example`, `your`, `www` and `forum`). On a pull request or a push with a known base it checks the added lines of the new commits.
A first push of a branch has no base; then only the tip commit is checked, because the built-in pattern flags public
hosts in older commits and in the current tree (forum and www links, the placeholder host in
`setup/env.example`). The gitleaks scan covers the whole history either way.

## The end-to-end script

    bash freeradius-configs/tests/run-eap-tests.sh          # fake ct-radius
    bash freeradius-configs/tests/run-eap-tests.sh --real   # real build, local fakes

Needs Ubuntu 24.04, `eapol_test` (package `eapoltest`), `openssl`, Node 24 and `npm ci` in `typescript/`. Ports 1812,
1813 and 18120 on 127.0.0.1 are fixed, so run only one of them at a time, also not next to another FreeRADIUS. Details:
`freeradius-configs/tests/README.md`.

## The compose setup script

    docker/compose-login-test.sh             # builds the image first
    docker/compose-login-test.sh --no-build  # uses the existing ct-radius-server:latest

Needs Docker with Compose, `eapol_test`, `openssl`, Node 24 and `npm ci` in `typescript/`; UDP ports 1812 and 1813 on
this host must be free (the test puts both services on the host network). The containers are called
`ct-radius-login-test-server` and `-refresh` (project `ct-radius-login-test`), so an installation on the same host is
not touched. With password-less `sudo` (CI) the root steps run as `docs/setup.md` says; without it they run in
containers (`ubuntu:24.04` for `set-permissions.sh`, `docker:cli` for `docker compose`, a small image with `logrotate`), so a member of the `docker`
group can run it. `KEEP=1` keeps the folder and the containers after a failure.

The fakes use a throw-away CA, and logins trust public CAs only ([#1](https://github.com/lub90/ct-radius/issues/1)).
A test-only `docker-compose.override.yml` therefore mounts that CA and an `inner-tunnel` whose exec lines differ from
the shipped one only by `NODE_EXTRA_CA_CERTS` (the script checks that). It also shortens the healthcheck of
`ct-radius-refresh` (limit 1 minute instead of 45, a check every 3 s, no start period); its command is the shipped one
plus `--max-age-minutes`. Everything else is the shipped setup.

## The contract run

    cd typescript && npm run test:contract

Runs ct-radius' contract cases (`typescript/tests/contract/cases/`, the same ones the fakes run in CI) against a real
ChurchTools **test** instance, with ct-pass-store's backend running locally as its contract sandbox. It never runs in
CI, never against a production instance and never against a deployed backend. Files: `typescript/scripts/contract.sh`,
`typescript/vitest.contract.config.ts`, `typescript/tests/contract/live/`.

### The credentials file `contract.local.json`

Both contract runs (this one and [the extension's](#the-extensions-contract-run)) read their instance, login tokens
and test persons from one file at the repository root: `contract.local.json`, gitignored. Start from the template:

    cp contract.local.example.json contract.local.json && chmod 600 contract.local.json

| Key | What |
| --- | --- |
| `apiUrl` | `https://<instance>/api`; only the test instance jeremia (`jeremia` or `jeremia-…` on `*.church.tools`) is accepted |
| `serviceToken` | ChurchTools login token of the service user (server run; stands in for ct-radius' own service user) |
| `operator` | `id` and login `token` of an admin with "administer persons" (extension run); `username` optional |
| `admin` | optional, same shape; prepares the instance in the server run and is the token the run reads ct-pass-store's values with (the backend sandbox too). Without it the operator does that; both may be the same person |
| `normals` | `id` and `username` of at least one normal test person (two to fill both group roles); no passwords |
| `firstName`, `lastName`, `email` | optional in every person entry; read by nothing but the privacy check |
| `persons` | `active`, `archived`, `deleted`: person IDs for the backend probe |

`contract.sh` passes only the file's path (`CT_CONTRACT_CONFIG`, default the root's `contract.local.json`, relative
paths against the root); `scripts/contract-config.mjs` reads it into memory. No token is ever in an environment
variable, on a command line or printed. The reader refuses the file, naming every problem but never a value, when it
is readable by group or others (it names the `chmod 600`), when the host isn't jeremia, or when a token or ID is
missing. Each run checks with `GET /whoami` that the admin's or operator's token belongs to the `id` in the file before
its first write.

The privacy check (`scripts/check-private.mjs`) reads the host and every `username`, `firstName`, `lastName` and
`email` in this file as forbidden terms. Fill in every test person's username, names and email (the old fixture files gave the check those automatically;
now only this file and `.private-terms` do). Without the file the pre-commit hook stops (`CT_PRIVATE_CHECK=skip` checks only the block list and the
built-in pattern).

### What it needs

| What | Where it comes from |
| --- | --- |
| ct-pass-store checkout | `CT_PASS_STORE_DIR`, default `../ct-pass-store` next to this repository; read only |
| ct-pass-store's backend code | the commit pinned in `typescript/tests/contract/ct-pass-store.lock`, exported from that checkout with `git archive` into `typescript/tests/contract/.cache/ct-pass-store-<sha>/` (gitignored) and installed there with `composer install` (dev packages, `--no-plugins --no-scripts`, no credential in the environment). Reused while complete. |
| instance, tokens, test persons | `contract.local.json` (above) |
| tools | `php` (8.3 CLI), `composer`, `git`, `tar` on `PATH` |
| on the instance | ct-pass-store's `settings` value with an https `backendUrl` and its `encryptionSettings` key (read with the admin's token, never written; ct-radius' service user has no rights on ct-pass-store); the ct-radius extension installed, or the right to create a custom module; the service user may view the ctradius extension and its `guests` and `settings` categories (ct-radius' own service user needs that too); the first of the `normals` has no ct-pass-store entry, `persons.active` exists without one, `persons.deleted` is unknown |

TODO(owner 2026-11-16): replace this lock + git-archive copy with a better sharing mechanism (e.g. a versioned release
artifact or package from ct-pass-store). To move to a newer ct-pass-store, put its commit into the lock file; the run
exports and installs it on the next start.

Before the first case the global setup (`live/setup.ts`) checks all of the above, also on the instance (with a short
sandbox start), and aborts with **one** list of everything missing; the run is never reported as passed without them.

### What it does on the instance

- **Removes leftovers first:** groups named `ct-radius contract test`, a `ctradius` module of that name, guest values
  with that username and settings values with `createdBy` of that name.
- **ChurchTools cases** (`live/ct.live.test.ts`), with the service user's token as ct-radius uses its own. The admin
  (its own login token) creates: a team group `ct-radius contract test` with the first of the `normals`
  (`active`), the second one or the admin (`waiting`) and the service user (`active`, so it can read
  the group); a second such group that is deleted right away (the "deleted group" case); a guest value with the
  username `ct-radius contract test`, and for one case a second one (expired) that is changed once, to see that a stored
  text comes back with the same content (the extension notices conflicting edits by it). If the ct-radius extension isn't installed it creates a module of that name
  with `guests` and `settings` categories (and a settings value when the category is empty), all removed afterwards.
  At the end it prints, redacted: the duration of a full refresh (`loadGroupsSnapshot` with the temporary group and
  `loadGuestsSnapshot`), the person count, and ChurchTools' answer to an invalid token.
- **Backend cases** (`live/backend.live.test.ts`): `php -S 127.0.0.1:<free port> backend/tests/Sandbox/router.php`
  from the exported tree, configured only through the variables of ct-pass-store's interface
  (`backend/docs/testing.md`, "Contract sandbox (interface for ct-radius)"): a fresh cache folder under `$TMPDIR` and a
  fresh JWT secret per start, two machine clients whose key pairs are made for the run and stay in memory (one with
  `entries:read`, one with none), and `requirePasswordForPasswordChange: false` in what the sandbox's backend reads.
  The sandbox reads the instance with the admin's token: the backend's own service user (`access.serviceUser`, created
  by ct-pass-store's setup) has no token in `contract.local.json`.
  Requests to the instance's `backendUrl` are routed to the sandbox; anything else on that origin is refused, so the
  deployed backend is never called. The first normal's entry is written through the sandbox (a user
  token signed with the sandbox's secret, a generated password that is never read) and deleted afterwards.
- **Parity** (`live/parity.live.test.ts`, no ChurchTools call): the password-policy copy against its source at the
  pinned commit, and a fresh ciphertext of ct-pass-store's `RsaPasswordCipher` decrypted by `CtPasswordService`.
- **Cleanup** runs at the end of the ChurchTools and the backend file, also after a failing case: last in, first out, every step even when one fails,
  then a read-only check that nothing named `ct-radius contract test` is left. Failures are printed and fail the run.

Everything the run prints goes through `live/redact.ts`: both tokens, the instance host, the backend URL, the
usernames and any `Login …`/`Bearer …` value are replaced by `<redacted>`; axios errors are reduced to method, URL,
status and body.

**A deleted group, measured 2026-11-22:** for the service user (not an admin) ChurchTools answers
`GET /groups/{id}/members` of a deleted group with **403** `error.forbidden.view`, not 404, the same as for a group
that never existed or one the user can't see. `GET /groups/{id}` tells them apart: 404 `error.notfound` for a deleted
or unknown group, 403 for an invisible one; an admin gets 404 on both. So `loadGroupsSnapshot` follows a 403 on the
members with `GET /groups/{id}` and treats only its 404 as a deleted group (members lose access, an error names it);
any other answer still fails the refresh. The contract case and the fake ChurchTools follow that.

**One contract run per instance at a time.** The run creates and deletes objects with fixed names; two runs on the
same instance would delete each other's objects.

### After a crash

A killed run can leave its objects behind. The next run removes the groups, the module, the guest and the settings
values itself. The first normal's ct-pass-store entry is the exception: the next run refuses to start ("already has a
backend entry"), because it never deletes an entry it did not write. Check that no real entry of that user is meant to
stay, then delete it by hand: as that user in the ct-pass-store extension, or as an admin in ChurchTools' custom
module data of `ctpassstore`, category `passwordStore`, the value whose `personId` is that user's id. Sandbox folders
(`$TMPDIR/ct-radius-sandbox-*`) of a crashed run are removed by the next run.

To see what the backend sandbox did, run with `CT_CONTRACT_KEEP_SANDBOX_LOGS=1 npm run test:contract`: each sandbox
stop copies its `logs/` folder and the PHP server's stderr, redacted like all output, into
`typescript/tests/contract/.cache/sandbox-logs/<time>-<port>/` (gitignored, owner-only). Delete that folder by hand.

### Timings

    cd typescript && CT_CONTRACT_TIMING=1 npm run test:contract -- --silent=false

Without `CT_CONTRACT_TIMING=1`, `live/timing.live.test.ts` is skipped (one skipped case); with it, the run takes about
25 s longer. It builds `dist/` (`tsc`) and runs the built CLI as child processes, as the `ct-radius-refresh` service and
FreeRADIUS' exec do, so node's start is included: a full `refresh` (twice), `node -e 0` and `refresh --help` as
baselines (node alone, node with every import), then 5 logins each for the first normal (snapshot fresh), the run's
temporary guest and a random unknown name. It prints, redacted, wall time per call (first run apart, then min/median/max),
when the answer reached stdout, the ChurchTools and backend requests per call (method and path only), per-module
times of the refresh and the backend request's latency. The assertions are sanity bounds only: the expected answers
and request counts, every login under FreeRADIUS' 10 s, a refresh under 120 s.

How it runs:

- Its own temporary group and guest (`prepareInstance`, as the ChurchTools cases) and its own sandbox start, with a
  machine client `ct-radius-timing` whose key is generated for the run. The first normal's backend entry is written
  through the sandbox and deleted afterwards (the file refuses to start when that person already has one).
- Every CLI call is `node --import live/timing-preload.mjs dist/index.js …`. The preload routes the instance's
  `backendUrl` to the sandbox (anything else on that origin is refused, as `routedFetch`) and records the process's
  HTTP requests through `node:diagnostics_channel`. The child's environment is `PATH` and the preload's variables only.
- ct-radius gets its config (`setup/config.json`'s shape, the temporary group as the only group) and `.env` as in
  production: the `.env` holds the service user's token, written mode 600 into a mode-700 folder
  `$TMPDIR/ct-radius-timing-*` with the keys, caches and logs, deleted at the end (also on exit).
- The backend's entry is encrypted with the instance's key, whose private half the run doesn't have: ct-radius gets a
  generated key of the same size, so the member's login fetches the entry, imports the key and fails to decrypt
  (Reject, checked in the log). An in-process comparison prints that a failing and a succeeding decrypt cost the same
  (a few ms).

The backend numbers are those of ct-pass-store's **local sandbox** (PHP's built-in server, which itself reads the
instance per request), not of the deployed backend: its network path is missing and its latency varies a lot between
runs. The login time without the backend is the guest's or the unknown name's after their first run.

## Manual run against the deployed backend (2026-12-12)

The contract run never calls a deployed backend. To close that gap before the release (#19), one manual run on
2026-12-12 used the ct-pass-store backend **deployed for the test instance** jeremia (not the production instance),
with a machine client registered there for this purpose (`keygen`, `entries:read`). It is a one-off, not a script in
this repository; repeat it by hand when the backend changes a lot.

**Real logins** (the Docker image of this branch, `setup/docker-compose.yml` with a test-only override for the host
network, PEAP/MSCHAPv2 with `eapol_test`):

| Case | Result |
| --- | --- |
| two members by `cmsUserId` (the template's `usernameFieldName`), right password | Accept, default VLAN |
| username in other case | Accept |
| wrong password, another member's password, a username from a field that isn't configured | Reject |
| two guests from the ctradius extension, assigned VLAN 40 and 20 | Accept with their VLAN |
| guest requesting a VLAN it isn't assigned | Reject |
| guest whose assigned VLAN isn't in `allowedVlans` of `config.json` | Reject (`... which is not in allowedVlans`) |

The start check said `ct-radius check: OK`, both refreshes succeeded, and no password, passphrase or token appeared in
`radius.log`, `authorize.log` or the container logs.

**The backend's answers**, through ct-radius' own `PassStoreBackendClient` and `CtPasswordService`:

| Case | Answer |
| --- | --- |
| member with an entry | 200, decrypts to the member's password |
| person without an entry | 404 `entry-not-found` (no entry, login rejected) |
| unknown person id | 404 (no entry, login rejected) |
| token signed with a foreign key, wrong `aud`, unknown (or removed) client id, not a JWT | 401 `invalid-token` |
| token older than its lifetime | 401 `token-expired` |
| the same token twice | 200, then 401 `invalid-token` (replay) |

A removed client wasn't revoked on the instance for this; the backend treats a disabled or removed client exactly like
an unknown id, which was checked.

**Latency** from a home connection, token signing included: one `GET /v1/entries/{id}` took 312 to 687 ms (median 384,
95th percentile 552 ms over 30 calls); fetch plus RSA decrypt 381 ms median. That is well inside the backend timeout of
3 s, but it is the largest part of a member's first login.

**Found:** right after a machine client is registered (or its key changed), the backend answers `401 invalid-token`
for up to 300 s: it caches the access settings that long (`MAX_CACHE_SECONDS` in ct-pass-store). Member logins are
rejected until then. Wait five minutes after registering the client before the first test login.

## The extension's contract run

    cd extension && npm run test:contract

Runs the extension's ChurchTools calls (the setup wizard's steps, the rights check, repair and revoke) against the real
test instance **jeremia** (`extension/tests/contract/setup.contract.test.ts`, `extension/scripts/contract.sh`). It never
runs in CI. It passed live on 2026-11-21 with the earlier password login and on 2026-11-22 with the operator's login
token (6 of 6 both times, operator's rights restored). The unit and browser tests run against the fake ChurchTools of ct-utils. The server's contract run above is separate.

- **Guard:** the instance comes from [`contract.local.json`](#the-credentials-file-contractlocaljson); the reader and
  the test both refuse before the first request unless the host is an https `jeremia` instance on `*.church.tools`.
  The service token is not needed.
- **Operator:** the file's `operator`, an admin with "administer persons", by its own login token; checked with
  `/whoami` before the first write.
- **What it does:** removes leftovers of earlier runs, creates three temporary groups `ct-radius contract test …` and (if
  the extension isn't installed) a temporary `ctradius` module, runs the wizard's calls, the rights check and a revoke,
  and removes everything again (last in, first out). It keeps only the missing categories `settings`, `access`, `guests`
  of an installed module, and puts the operator's own rights back exactly as they were.
- **The snapshot file blocks re-runs:** before its first change the run records the operator's own ctradius grants in
  `extension/tests/contract/.cache/operator-rights-snapshot.json` (gitignored) and deletes the file only after the
  restore is verified. If a run was killed or the restore failed, the file stays, the next run refuses to start and the
  output names the grants to **restore by hand** (person, rights and category IDs). Do that in ChurchTools, then delete
  the file and start again.
- **One run per instance at a time**, as for the server's run.
