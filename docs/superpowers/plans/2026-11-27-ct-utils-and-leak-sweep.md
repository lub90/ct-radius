# Server on ct-utils v0.1.0 and leak sweep — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** ct-radius' server talks to ChurchTools only through ct-utils v0.1.0's client (no failed request can carry the
login token), the old subtree copy is gone, and every other way a secret can leave the system is checked, fixed and
pinned by a guard test.

**Architecture:** `createChurchToolsClient` wraps ct-utils' `createClient`; the two former `ExtensionData` call sites
use `createCtApi` behind a small `ctStep` helper that keeps error messages useful (step, method, path, status, never a
header). The sweep is an inventory of secrets × sinks, done per area (server, shipped configs, extension), each real
finding fixed with a sentinel-based guard test.

**Tech Stack:** TypeScript (Node 24 ESM), vitest, `ct-utils` (git dependency, `github:lub90/ct-utils#v0.1.0`),
`@churchtools/churchtools-client` `^1.7.3`, pino, FreeRADIUS 3 (Ubuntu 24.04), Docker, Vue 3 extension.

**Spec:** `docs/superpowers/specs/2026-11-27-ct-utils-and-leak-sweep-design.md`

## Global Constraints

- Branch `feature/backend-cleanup`. Never merge, never push. Every commit passes `.githooks/pre-commit`; never
  `--no-verify`, never `CT_PRIVATE_CHECK=skip`.
- Read only: `../ct-pass-store` (and its worktrees) and any ct-utils checkout. A bug found there is reported, not fixed.
- No live ChurchTools or backend call by implementers. The contract run against jeremia (`npm run test:contract`) is
  started by the controller only. Never open, print or write `contract.local.json`, `extension/.env`, ct-pass-store's
  `.private-terms`, `backend/phpunit.xml` or contract fixtures. Tests use invented values and sentinels only.
- Network: the npm registry and github.com may be used for installs (`npm install`, `npm ci`, `npx -y npm@11`).
- `"ct-utils": "github:lub90/ct-utils#v0.1.0"`; `@churchtools/churchtools-client` `^1.7.3`; lockfiles resolve ct-utils
  over **https**, never `git+ssh` (CI runners and Docker builds have no SSH key).
- No change to what a login decides, to refresh timing or caches, or to the number of ChurchTools calls.
- Log lines and errors name step, method, path (IDs only) and status plus ChurchTools' message; never a header, token,
  password, key, NT hash or secret.
- Guards check the sentinel, `Login <sentinel>`, `Bearer <sentinel>` and a header named `Authorization` — not the plain
  word "Login".
- Every guard runs the real code path (HTTPS fakes from `typescript/tests/fakes/`), not a mock of the code under test.
- `npm audit --audit-level=high` stays at 0 in `typescript/` and `extension/`.
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. ChurchTools times out or refuses the connection during a refresh → the refresh fails, the old snapshot stays, and the
   log line names the step with no token (Task 2 `refresh keeps the old snapshot when ChurchTools times out`).
2. The `settings` category holds two values (a corrupt save) → warning and no guest prefix, logins keep working
   (Task 3 `two settings values give no prefix and a warning`).
3. The backend answers 5xx or times out → the login is rejected within the time limit and neither the machine token nor
   a password appears in logs or the RADIUS reply (Task 4 `backend failure leaks no Bearer token`).
4. A guest value with malformed JSON that contains a password → the skip warning names the value's ID only, never its
   content (Task 4 `skipped guest value is logged by id only`).
5. Installing without an SSH key (CI runner, Docker build) → `npm ci` succeeds over https (Task 1
   `lockfiles resolve ct-utils over https`).

---

### Task 1: ct-utils as a dependency (install, lockfiles, Docker)

**Files:**
- Modify: `typescript/package.json`, `typescript/package-lock.json`, `extension/package-lock.json` (only the ct-utils
  and ct-extension-utils `resolved` URLs, if they say `git+ssh`), `docker/ct-radius-server/Dockerfile`
- Create: `scripts/check-lockfiles.mjs`, `scripts/check-lockfiles.test.mjs`
- Modify: `.github/workflows/ct-radius.yml`, `.github/workflows/extension.yml` (run the check)

**Interfaces:**
- Produces: `ct-utils` importable in `typescript/` (`import { createClient, createCtApi, CtHttpError, CtForbiddenError,
  NotAuthenticatedError } from "ct-utils"`); `node scripts/check-lockfiles.mjs` exits ≠ 0 when any lockfile in
  `typescript/` or `extension/` has a `resolved` starting with `git+ssh:`.

- [ ] **Step 1: Failing test** `scripts/check-lockfiles.test.mjs` (node --test): `lockfiles resolve ct-utils over https`
  — a temp lockfile with `"resolved": "git+ssh://git@github.com/lub90/ct-utils.git#<sha>"` → exit 1 and the package
  name in stderr; with `git+https://github.com/lub90/ct-utils.git#<sha>` → exit 0; the real repo → exit 0 after Step 3.
- [ ] **Step 2:** `node --test scripts/check-lockfiles.test.mjs` → FAIL (script missing).
- [ ] **Step 3:** Implement the script; add the dependency and the client bump in `typescript/`; regenerate the
  lockfile; rewrite `git+ssh` URLs to `git+https` in both lockfiles (same commit SHA). Copy the extension's handling of
  ct-utils' optional `@emnapi` entries if `npm ci` needs it. Add a CI step `node scripts/check-lockfiles.mjs` to both
  workflows (before `npm ci`).
- [ ] **Step 4:** Dockerfile: both stages must install the git dependency without SSH. Choose git in the build stage plus
  copying the pruned `node_modules` to the runtime stage, or git in both; write the reason as a comment. Don't build the
  image (no Docker access); `docker/ct-radius-server/build.sh` stays usable.
- [ ] **Step 5: Verify:** in a clean `git archive HEAD` copy (scratchpad): `npm ci` in `typescript/` with the local npm
  and with `npx -y npm@11 ci`, both in `typescript/` and `extension/` → success, with `GIT_SSH_COMMAND=false` set so any
  SSH attempt fails. `npm test`, `npx tsc --noEmit` (typescript), `npm test` (extension) → green.
  `npm audit --audit-level=high` → 0 in both. `node --test scripts/*.test.mjs` → green.
- [ ] **Step 6: Commit.**

### Task 2: The ChurchTools client from ct-utils, and its leak guard

**Files:**
- Modify: `typescript/src/core/churchtoolsSetup.ts`
- Test: `typescript/tests/core/churchtoolsSetup.leak.test.ts` (new), `typescript/tests/core/cache/SnapshotCache.test.ts`
  (one added case)

**Interfaces:**
- Consumes: Task 1's dependency; `tests/fakes/FakeChurchTools.ts`, `tests/fakes/testCa.ts`.
- Produces: `createChurchToolsClient(serverUrl: string, loginToken: string, requestTimeoutMs?: number):
  ChurchToolsClientType` (unchanged signature) returning ct-utils' `createClient({ baseUrl: serverUrl, loginToken,
  timeoutMs: requestTimeoutMs })`; `ChurchToolsClientType` stays exported. No other `new ChurchToolsClient` in `src/`.

- [ ] **Step 1: Failing tests** in `churchtoolsSetup.leak.test.ts`, token `SENTINEL-ct-token-7f3a`, against the HTTPS fake
  forced to answer 401, 403, 404, 500, to stall past `requestTimeoutMs: 200`, and against a closed port (refused). For
  each, `no token in a failed request's error`: the caught error's `JSON.stringify` (with a circular-safe replacer),
  `util.inspect(e, { depth: 10 })`, `String(e)` and pino's `err` serializer output contain neither the sentinel nor
  `Login SENTINEL` nor an `Authorization` key. Plus `the token is still sent`: the fake saw `Authorization: Login
  SENTINEL-ct-token-7f3a` on the request.
- [ ] **Step 2:** In `SnapshotCache.test.ts`: `refresh keeps the old snapshot when ChurchTools times out` — a loader using
  the real client against the stalling fake; the old snapshot stays, the logged line names the step and contains no
  sentinel.
- [ ] **Step 3:** Run both files → the leak test FAILS on the current client (axios config carries the header).
- [ ] **Step 4:** Implement; keep `deactivateLogging()`. Run the focused tests → PASS; full `npm test` and
  `npx tsc --noEmit` → green.
- [ ] **Step 5: Commit.**

### Task 3: Settings and guests through ct-utils' API; the subtree copy removed

**Files:**
- Create: `typescript/src/core/ctStep.ts`, `typescript/tests/core/ctStep.test.ts`
- Modify: `typescript/src/core/modules/ct-groups/loadGroupsSnapshot.ts` (`loadGuestPrefix`, `isNotFound`, the members
  and group calls' error messages), `typescript/src/core/modules/ct-guests/loadGuestsSnapshot.ts`,
  `typescript/tests/contract/cases/ct.cases.ts`, `typescript/tests/fakes/FakeChurchTools.ts` (+ its test),
  `typescript/tests/core/modules/ct-groups/loadGroupsSnapshot.test.ts`,
  `typescript/tests/core/modules/ct-guests/loadGuestsSnapshot.test.ts`
- Delete: `typescript/src/ct-utils/`, `typescript/tests/ct-utils/noTokenInErrorOutput.test.ts`

**Interfaces:**
- Consumes: Task 2's client.
- Produces: `class CtStepError extends Error { step: string; method: string; path: string; status?: number }` (with
  `cause`) and `ctStep<T>(step: string, method: string, path: string, call: () => Promise<T>): Promise<T>` in
  `src/core/ctStep.ts`. Message: `` `${step}: ${method} ${path}: ${reason}` `` where `reason` is ct-utils' message
  (e.g. `ChurchTools answered 403` or ChurchTools' own) or the network error's message; `status` from
  `CtHttpError.status`/403/401/axios `response.status`. A `CtStepError` keeps `instanceof` checks of the cause possible
  through `cause`.

- [ ] **Step 1: Failing tests** `ctStep.test.ts`: `names step, method, path and status`; `keeps the cause`;
  `message carries no header even if the cause had one` (cause with `config.headers.Authorization: "Login SENTINEL"`).
- [ ] **Step 2: Failing tests** for the outcome table (spec 5.2), in `loadGroupsSnapshot.test.ts` with the HTTPS fake:
  - `missing ctradius module fails the refresh` (fake answers **400** for an unknown module key, as ChurchTools does);
  - `missing settings category gives no prefix and a warning` (warning text exactly
    `ct-guests settings not found, assuming no guest prefix`, prefix `""`);
  - `no settings value gives no prefix and a warning`; `two settings values give no prefix and a warning`;
  - `403 on the settings values fails the refresh`; `500 on the categories fails the refresh`.

  In `loadGuestsSnapshot.test.ts`: missing module, missing category, 403 and 500 each fail the refresh with a message
  starting `ct-guests:` and naming method and path. Existing tests stay green.
- [ ] **Step 3:** Change the fake: unknown module key → `400` `{ message: "validation.integer" }`-shaped answer as
  ChurchTools gives it (copy the shape from ct-utils' fake or contract case, `git show ct-utils/main:src/fake/
  fake-churchtools.ts`); add a contract case in `ct.cases.ts` `unknown module key answers 400` so the live run checks it.
  Port the other `ExtensionData` uses in `ct.cases.ts` to `createCtApi`.
- [ ] **Step 4:** Run → FAIL. Implement with `createCtApi(client, "ctradius")` (settings) and the guests' key from
  `CT_GUESTS`, every API call and the direct members/group/persons calls wrapped in `ctStep`. Keep the deleted-group
  rule (403 on members + 404 on `GET /groups/{id}`) reading `status`.
- [ ] **Step 5:** Delete the subtree copy and the old guard; `grep -rn "ct-utils/lib" typescript/` → nothing.
  `npm test`, `npx tsc --noEmit`, `node --test scripts/*.test.mjs`, FreeRADIUS e2e mock mode
  (`freeradius-configs/tests/run-eap-tests.sh`) → green.
- [ ] **Step 6: Commit.**

### Task 4: Leak sweep — server, backend client, shipped configs and scripts

**Files:**
- Create: `docs/security/leak-sweep.md` (inventory and results), `typescript/tests/guards/leakSweep.test.ts`
- Modify: whatever the sweep finds (expected candidates: `typescript/src/core/modules/ct-groups/PassStoreBackendClient.ts`,
  `CtPasswordService.ts`, `MachineToken.ts`, `src/keygen.ts`, `src/refresh.ts`, `src/authenticateUser.ts`, `src/core/
  Config.ts`, `loadGuestsSnapshot.ts`, `freeradius-configs/**`, `docker/**`, `setup/**`, scripts)
- Modify: `docs/setup.md` (operator warnings)

**Interfaces:**
- Consumes: `ctStep` (Task 3), the fakes, the e2e secret-in-log guard (`freeradius-configs/tests/run-eap-tests.sh`).
- Produces: `docs/security/leak-sweep.md` with a table `Secret | Sink | Checked how | Result | Fix/guard`, read by
  Task 5 and 6.

- [ ] **Step 1: Inventory** in `leak-sweep.md`. Secrets: ChurchTools login token; machine client private key and its
  passphrase; backend machine token (JWT, `Authorization: Bearer`); user passwords and NT hashes; guest passwords; RADIUS
  shared secrets; TLS private keys. Sinks: pino/console (stdout = FreeRADIUS reply, stderr = its log); exception
  messages reaching logs or `Reply-Message`; `refresh` and `keygen` output; FreeRADIUS configs (`auth_goodpass`,
  `auth_badpass`, `linelog`, `detail`, exec `output_pairs`, debug); entrypoints/scripts (`set -x`, echoed env, files
  written world-readable); `setup/docker-compose.yml` and generated files. Every pair the code can produce gets a row.
- [ ] **Step 2: Failing guards** for the rows marked "possible" (one `it` per row in `leakSweep.test.ts`, real path,
  sentinel values), at least: `backend failure leaks no Bearer token` (FakeBackend answers 500, 401 and stalls; the
  thrown error, the pino output and the `RadiusResponse` contain no sentinel token and no sentinel password);
  `skipped guest value is logged by id only` (a guest value `{"username":"g1","password":"SENTINEL-pw` (malformed)
  → the warning names the value ID, not its content); `keygen output never contains the private key or passphrase`;
  `config errors never print a secret value` (invalid config with sentinel secrets → error text has no sentinel).
  Shell/config findings: extend `run-eap-tests.sh`'s guard or add a static check test; say which in the table.
- [ ] **Step 3:** Run → note which fail (that is the finding list). Fix each in the file that ships it; operator-side
  settings go as a warning into `docs/setup.md` ("never run FreeRADIUS with `-X` or `auth_goodpass = yes` in
  production: it logs passwords").
- [ ] **Step 4:** `npm test`, `tsc`, e2e mock mode and, if `eapol_test` is available, `--real` mode → green. Fill the
  table's Result column (no secret values, no private terms).
- [ ] **Step 5: Commit** (fixes and guards may be several commits).

### Task 5: Leak sweep — extension

**Files:**
- Modify: `docs/security/leak-sweep.md` (extension rows), extension files the sweep finds
- Create: `extension/tests/rules/leakSweep.test.ts` (or the folder the extension's vitest config uses for logic tests)

**Interfaces:**
- Consumes: Task 4's table format; ct-utils errors (the extension already uses ct-utils v0.1.0).

- [ ] **Step 1: Inventory rows** for the extension: secrets it handles (generated guest passwords, the operator's
  ChurchTools session, settings values); sinks: `console.*`, error toasts/dialogs, printed guest slips, the built bundle
  (`extension/scripts/check-dist.mjs` already checks dev credentials), URLs/query strings, local storage.
- [ ] **Step 2: Failing guards** per "possible" row (mount the real component or call the real store with the fake
  ChurchTools of `ct-utils/testing`), at least `a failed save shows no password in the error message` and
  `no console call receives a ChurchTools error object with request data`.
- [ ] **Step 3:** Fix; `npm test`, `npm run typecheck`, `npm run lint`, `npm run build` (dist check) → green. Fill the
  rows. **Step 4: Commit.**

### Task 6: Docs, TODO and the final check

**Files:**
- Modify: `docs/testing.md` (guards added, where the sweep is documented), `README.md` if it names the subtree,
  `TODO.md` (tick "Token leak, full sweep" and "Server on ct-utils v0.1.0"; add reported ct-utils/ct-pass-store
  findings and anything left), `typescript/src/ct-utils` mentions anywhere in docs.

- [ ] **Step 1:** `grep -rn "ct-utils/lib\|src/ct-utils\|ExtensionData" --exclude-dir=node_modules .` outside
  `docs/superpowers/` and `CHANGELOG`s → only historical mentions.
- [ ] **Step 2:** Update the docs and the TODO.
- [ ] **Step 3:** Full verification: `npm test` + `tsc` (typescript), extension `npm test` + build,
  `node --test scripts/*.test.mjs`, e2e mock mode. The controller then runs `npm run test:contract` (typescript) against
  jeremia: 19 cases expected (18 + `unknown module key answers 400`), cleanup clean.
- [ ] **Step 4: Commit.**
