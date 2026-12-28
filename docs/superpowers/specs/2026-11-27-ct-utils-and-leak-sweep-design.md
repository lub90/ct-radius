# ct-radius server on ct-utils v0.1.0, and a sweep for leaking secrets (Design)

> **Superseded in part:** the inventory of secrets is kept in `docs/security/leak-sweep.md`.

> Status: approved approach (owner, 2026-11-27: "A"); design written for review. Branch `feature/backend-cleanup`.
> Follows the test layers (`2026-11-15-test-layers-design.md`) and the TODO entry "Security" in `TODO.md`.

## 1. Intent and why

ct-radius' server writes the ChurchTools login token into its logs whenever a ChurchTools request fails: the raw axios
error carries `Authorization: Login <token>` in its config and request objects. On this branch the known places are
patched one by one (`loggableError` in `SnapshotCache` and in the subtree copy of ct-utils). The owner wants the leak
closed **by construction**, the way ct-pass-store and the ct-radius extension already do it, and then a systematic
search for every other way a secret can get out, each closed with a guard test.

Today the server uses `typescript/src/ct-utils/`, a `git subtree` copy of `github.com/lub90/ct-utils` from January 2026
(split `c7c7f56`) plus the local leak patch. Upstream ct-utils is now v0.1.0: a typed API (`createCtApi`) and a client
factory (`createClient`) whose response interceptor removes `Authorization` and the request objects from every
rejected request before it is rethrown. `ExtensionData.ts`/`Permissions.ts` no longer exist upstream. The extension and
ct-pass-store use it as `github:lub90/ct-utils#v0.1.0`.

## 2. Goals, non-goals, anti-goals

Goals:
- The server talks to ChurchTools only through a client made by ct-utils' `createClient`, so no failed request can
  carry the login token anywhere, whichever code path logs or rethrows it.
- `typescript/src/ct-utils/` is deleted; the server, the extension and ct-pass-store use the same ct-utils.
- Every path where a secret could reach a log, an exception message, a RADIUS reply, stderr/stdout or the extension UI
  is checked; each real finding is fixed and pinned by a guard test.

Non-goals:
- No change to what a login decides, to the refresh job, the caches or their timings, or to the number of ChurchTools
  calls (the speed-up stays as built).
- No change to the ct-utils repo or ct-pass-store (both read only). A bug found in ct-utils is reported to the owner.
- No merge to `main`/`develop`, no push.

Anti-goals (a failure even if it works):
- Error messages that no longer say what failed. A log line must still name method, path and status (and
  ChurchTools' message), just never a header, token, password or key.
- A login path that becomes slower or makes a ChurchTools call it didn't make before.
- A guard test that only proves a mock: every guard runs the real code path with a sentinel secret.

## 3. Constraints

- Branch `feature/backend-cleanup`; never merge, never push. Pre-commit hook on every commit, never bypassed.
- Never write into `../ct-pass-store`, its worktrees or a ct-utils checkout.
- Live calls only in the contract runs against the jeremia test instance (`npm run test:contract`), with credentials
  from `contract.local.json`, which is never read, printed or written by the agents.
- `@churchtools/churchtools-client`: ct-utils needs `>= 1.7.1`; the server has `^1.5.2` today. It moves to the
  extension's range (`^1.7.3`).
- ct-utils is a git dependency that builds itself on install (`prepare: tsc`). Every place that installs the server's
  dependencies must cope: local, CI (`npm ci` in `typescript/`), and both Docker stages (`docker/ct-radius-server/
  Dockerfile`: `npm ci` in the build stage, `npm ci --omit=dev` in the runtime stage). The lockfile pins the commit.
- Docker can't be run by the agents here (no access to the Docker socket); the image build is checked by the owner.

## 4. Approaches

- **A (chosen by the owner): move the server to ct-utils v0.1.0 and drop the subtree copy, then sweep.** Same library
  as the extension and ct-pass-store; the token is stripped in the client, so new code paths are safe too. Costs a
  dependency change that touches install, CI and Docker.
- B: keep the subtree with the local patch, sweep and add guards only. Faster, but the server stays on an old copy and
  every new error path has to be protected by hand.

## 5. Design

### 5.1 The client

`src/core/churchtoolsSetup.ts` `createChurchToolsClient(serverUrl, loginToken, requestTimeoutMs?)` keeps its signature
and returns `createClient({ baseUrl: serverUrl, loginToken, timeoutMs: requestTimeoutMs })` from ct-utils. That client
sends `Authorization: Login <token>` without the client's own 401 re-login, as today. `deactivateLogging()` stays.
All server code that calls ChurchTools (the ct-groups and ct-guests snapshot loaders, the auth provider, the refresh
command) gets its client from here; no `new ChurchToolsClient` elsewhere.

### 5.2 The two former ExtensionData call sites

- **ct-radius settings** (`loadGroupsSnapshot.ts` `loadGuestPrefix`, module `ctradius`, category `settings`, exactly one
  value): read through `createCtApi(client, "ctradius")`: `moduleId`, `categories`, `values`. The outcomes stay what the
  real instance gives today (my call, from the old `ExtensionData` + `isNotFound`):

  | Situation | ChurchTools / ct-utils | Outcome (unchanged) |
  | --- | --- | --- |
  | module `ctradius` missing | ChurchTools `400` for an unknown key; ct-utils `moduleId` → `null` | refresh fails (today the `400` fails it) |
  | category `settings` missing | absent from `categories()` | warning "ct-guests settings not found, assuming no guest prefix", prefix `""` |
  | zero or several values | `values()` length ≠ 1 | same warning, prefix `""` |
  | no right to see the values | `CtForbiddenError` (403) | refresh fails |
  | any other error | `CtHttpError`, network error | refresh fails |

  The message-text matching in `isNotFound` goes away; decisions use ct-utils' results and error types.
- **Guest list** (`loadGuestsSnapshot.ts`, module `ctradius`, guest category): the same API; a missing module or
  category, a 403 or any other error fails the refresh, as today.
- **Error messages** (my call): a small shared helper wraps each ct-utils API call and rethrows with the step, method
  and path (e.g. `ct-guests: GET /custommodules/{id}/customdatacategories/{id}/customdatavalues: ChurchTools answered
  403 (<ChurchTools' message>)`), keeping the original error as `cause`. Direct client calls get the same treatment
  where they are caught (`loadGroupsSnapshot`). The path holds IDs only, never a secret.

Group members, the single group and all persons stay direct calls on the same client (`getAllPages`, `get`): ct-utils
has no "all persons, all pages" call, and `loadGroupsSnapshot`'s 404/403 rules (including the deleted-group rule of
`5f03a3a`) read the HTTP status, which the stripped error keeps.

### 5.3 Removing the copy

Delete `typescript/src/ct-utils/` and `tests/ct-utils/noTokenInErrorOutput.test.ts`; the contract cases
(`tests/contract/cases/ct.cases.ts`) use ct-utils' API instead of `ExtensionData`. `loggableError` stays for non-HTTP
errors (it is harmless and still useful in `SnapshotCache`). The HTTPS fake `tests/fakes/FakeChurchTools.ts` keeps
being the server's fake; it must answer every request ct-utils makes for these calls the way ChurchTools does (the
existing contract cases check that against the real instance). ct-utils' own in-memory fake is not adopted for the
server.

### 5.4 Leak sweep

1. **Inventory of secrets:** the ChurchTools login token; the machine client's private key and its passphrase; the
   backend's machine token (JWT) and any `Authorization: Bearer`; user and guest passwords, NT hashes; the RADIUS shared
   secret; TLS private keys; the contract credentials.
2. **Inventory of sinks:** pino and `console` output (stdout is FreeRADIUS' reply channel, stderr its log); exception
   messages that reach a log or a RADIUS `Reply-Message`; the refresh command's and `keygen`'s output; FreeRADIUS'
   configuration (debug mode, `auth_goodpass`/`auth_badpass`, `linelog`, exec logging); container entrypoints and
   scripts (`set -x`, echoed env); `docker-compose.yml` and generated files; the extension's `console`, error dialogs
   and the built bundle; docs examples.
3. Each secret × sink pair that the code can produce is checked. A finding gets a fix and a guard test that runs the
   real path with a sentinel value and asserts the sentinel is absent. Findings that are operator settings (e.g.
   FreeRADIUS options) go into `docs/setup.md` as a warning.
4. Scope (my calls): the server, including `PassStoreBackendClient` (Bearer machine token, decrypted passwords) and
   `keygen`; the extension; the shipped FreeRADIUS configs, Docker files, compose file and scripts. A real finding in a
   file this repo ships is fixed there. Only what an operator changes in their own installation (e.g. running
   FreeRADIUS with `-X`, turning on `auth_goodpass`) is a warning in `docs/setup.md`. Findings in ct-pass-store's
   backend or in ct-utils are reported to the owner, not fixed.
5. One required guard for 5.1: a ChurchTools request through `createChurchToolsClient` against the HTTPS fake that
   fails (401, 403, 404, 500, timeout, refused connection) yields an error in which neither the sentinel token nor an
   `Authorization` header appears anywhere (checked: the sentinel, `Login <sentinel>` and a header named
   `Authorization`; not the plain word "Login", which can occur in ordinary text), including `JSON.stringify`, `util.inspect` and pino's serializer output, and the e2e
   secret-in-log guard runs with a failing ChurchTools.
6. The results of the sweep (pairs checked, findings, fixes) go into `docs/testing.md` or a section of the plan's
   report, without any secret value.

### 5.5 Install, CI, Docker

- `typescript/package.json`: `"ct-utils": "github:lub90/ct-utils#v0.1.0"`, `@churchtools/churchtools-client` `^1.7.3`;
  lockfile regenerated; `npm audit --audit-level=high` stays at 0.
- The builder may reach the npm registry and github.com for installs (as in the earlier dependency update) and copies
  the extension's lockfile handling for ct-utils (including the optional `@emnapi` entries newer npm needs).
- CI: `npm ci` in `typescript/` must work on the runner with the git dependency. Acceptance here: `npm ci` in a clean
  checkout locally, also with the newest npm 11; the runner itself is confirmed with the CI log or the next CI run
  (owner).
- Docker: both stages must install the git dependency (git in the build image, or copy the built `node_modules` from
  the build stage and prune dev dependencies; the builder chooses and says why). The owner builds and starts the image.

### 5.6 Verification

`npm test` and `tsc --noEmit` in `typescript/`, the extension's tests and build, the FreeRADIUS e2e in mock and real
mode (all scenarios, the 8 s limit, the secret-in-log guard), and one contract run against jeremia (`npm run
test:contract`, 18 cases) after the move.

## 6. Left to the builder

- How the API calls are wrapped (a small module per call site or one shared helper), as long as 5.2's outcomes hold.
- The Docker approach in 5.5, with a reason.
- Order of the sweep and how findings are grouped into tasks.
- Whether `loggableError` can be simplified once the client strips the token (it must keep working for non-HTTP errors).
