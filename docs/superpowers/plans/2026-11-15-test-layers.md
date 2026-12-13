# Test Layers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Test layers that catch customer-visible login failures and security breaches: leak protection before
commits, HTTPS fakes checked by contract cases, the real login path through FreeRADIUS in CI, guard tests, extension
view tests, a contract run by hand against the test instance, and GitHub CI.

**Architecture:** `FakeChurchTools` and `FakeBackend` are `node:https` servers with a per-run test CA; the real
`ChurchToolsClient` and `fetch` talk to them. One case file per service runs against the fakes in `npm test` and
against the test instance (ChurchTools) plus ct-pass-store's local sandbox (backend) in `npm run test:contract`. The
FreeRADIUS script gains a mode that runs the built `dist/index.js` against the fakes, started by a small launcher.

**Tech Stack:** TypeScript, Node 24, vitest, `node:https`, `jose`, `@churchtools/churchtools-client`, `undici`
(global dispatcher for the test CA), Vue 3 + Vuetify + `@vue/test-utils` + `jsdom`, FreeRADIUS 3.2 + `eapol_test`,
gitleaks 8.30.1, GitHub Actions, PHP 8.3 CLI (only for the contract run and the one-time encryption sample).

**Spec:** `docs/superpowers/specs/2026-11-15-test-layers-design.md`

## Global Constraints

- Branch `feature/backend-cleanup`. Never merge, never push.
- **The ct-pass-store repo is read only.** Never write into `../ct-pass-store` or any of its worktrees (read, import,
  run `php` with its code: fine; create files there: never). Sandbox caches and logs go to `$TMPDIR`.
- **No live call except the contract run** (`npm run test:contract`, Task 11), and that only against the instance in
  ct-pass-store's `backend/phpunit.xml`, with ct-pass-store's local sandbox as backend. Never the deployed backend.
- **Credentials:** `CT_API_URL` and `CT_API_TOKEN` are read from `$CT_PASS_STORE_DIR/backend/phpunit.xml` (default
  `../ct-pass-store`; during this work the worktree with `CPS_SANDBOX_MACHINE_CLIENTS`:
  `CT_PASS_STORE_DIR=../ct-pass-store-sandbox-mc`) and passed only into the test process. Never
  printed, never written into a file, `.env`, a log, a commit, a test name or a report. Fixture users from
  `$CT_PASS_STORE_DIR/backend/tests/Contract/fixtures/` (or `CT_FIXTURES_DIR`). No password is ever an environment
  variable.
- **No private value in the repo.** Instance host, backend URL, fixture user names and every `.private-terms` term
  never appear in a committed file. Use `<instance>`, `ct.example`, `backend.example` and invented names.
- Every commit passes the pre-commit hook from Task 1 (from Task 1 on). Never use `CT_PRIVATE_CHECK=skip` or
  `--no-verify`.
- The contract run never writes ct-pass-store's `settings` or `access` categories on the instance.
- Temporary objects on the instance are named exactly `ct-radius contract test`.
- Login time limit in the FreeRADIUS end-to-end run: every ct-radius exec under **8 s**.
- Pinned versions: gitleaks `8.30.1`, sha256 `551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb`;
  `actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1`;
  `actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0`; Node `24`.
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. A contract run with any prerequisite missing must abort before the first case and list everything missing, never
   report success (Task 11, `setup.unit.test.ts`).
2. The end-to-end run must fail if ct-radius never actually ran: it checks ct-radius' own log lines exist for each
   real-mode scenario (Task 7).
3. Error messages from the ChurchTools library (axios errors carry request headers with the token) must be redacted
   before printing (Task 11, `redact.unit.test.ts` with an axios-shaped error).
4. Cleanup on the instance runs after a failing case and removes leftovers of a crashed run first (Task 11,
   `cleanup.unit.test.ts` with a fake admin session).
5. The fake's paging must match ChurchTools' `meta.pagination` shape and page size, or paging bugs hide (Task 3:
   the fake serves at least 3 pages in its own tests; the contract case compares `getAllPages` length with
   `meta.pagination.total`).

---

### Task 1: Leak protection before commits [security-critical]

**Files:**
- Create: `scripts/check-private.mjs`, `scripts/check-private.test.mjs`, `.githooks/pre-commit`,
  `scripts/install-hooks.sh`, `.gitleaks.toml`
- Modify: `README.md` (one "Development" paragraph: run `bash scripts/install-hooks.sh` once)

**Interfaces:**
- Produces: `node scripts/check-private.mjs --staged` (hook), `--range <a>..<b>`, `--all` (CI). Exit 0 clean, 1 on
  a hit, 2 when a required source can't be read. Output per hit: `<file>:<line>: matches block list entry #<n>`
  (never the term).

Port the approach of `../ct-pass-store/scripts/check-private.mjs` (read it; same term rules: case-insensitive, runs of
space/dot/hyphen/underscore match each other or nothing, `## allow: <glob>` suffix). Term sources, in this order:
`$CT_PRIVATE_TERMS` or `$CT_PASS_STORE_DIR/.private-terms` (default `../ct-pass-store/.private-terms`); the host of
every `https://` value in `$CT_PASS_STORE_DIR/backend/phpunit.xml`; every `username`, `firstName`, `lastName`, `email`
string in the fixture JSON files. Fixture values that equal a generic project word (`churchtools`, `ctradius`,
`ct-radius`, `admin`, `test`, case-insensitive) or are shorter than 4 characters are skipped; the check prints
`skipped <k> generic fixture terms`. In `--all`/`--range` mode with no sources at all (CI) it runs only its built-in
patterns (any `*.church.tools` host other than `xyz.church.tools`) and says so. In `--staged` mode a missing source
is exit 2 unless `CT_PRIVATE_CHECK=skip`.

The hook runs `gitleaks git --staged --redact --no-banner --config .gitleaks.toml` (if `gitleaks` is not installed:
exit 2 with an install hint) and then `node scripts/check-private.mjs --staged`.

`.gitleaks.toml`: `useDefault = true`, one `[[allowlists]]` per committed test value, each with a description:
the five PEM files by exact path (`typescript/tests/core/modules/ct-groups/fixtures/keys/machineKey1Encrypted.pem`,
`.../machineKey1Plain.pem`, `.../rsaNotEd25519Encrypted.pem`, `typescript/tests/ct-groups/fixtures/keys/privateKey1Encrypted.pem`,
`.../privateKey1.pem` — check current paths with `git ls-files '*.pem'`, include every committed test PEM), and the
invented `Blub…` passwords by `condition = "AND"`, exact path and exact value regex (the files of the 7
`generic-api-key` findings, including the historical paths `tests/test.env`, `tests/test_config.py`,
`python/tests/...`).

- [ ] **Step 1: Write failing tests** in `scripts/check-private.test.mjs` (`node --test`), with temp dirs and invented
  terms only: `hit is reported with entry number, not the term`; `spaced/dotted variants match`; `allow glob
  suppresses a hit in a matching path only`; `fixture username "churchtools" is skipped and counted`;
  `phpunit host becomes a term`; `--staged with unreadable sources exits 2`; `CT_PRIVATE_CHECK=skip exits 0 with a
  warning`; `CI mode flags a non-placeholder church.tools host and accepts xyz and example`.
- [ ] **Step 2:** `node --test scripts/check-private.test.mjs` → FAIL (module missing).
- [ ] **Step 3:** Implement `scripts/check-private.mjs`, the hook, `install-hooks.sh` (`git config core.hooksPath .githooks`).
- [ ] **Step 4:** `node --test scripts/check-private.test.mjs` → PASS; `node scripts/check-private.mjs --all` → exit 0
  over the whole history; `gitleaks git --config .gitleaks.toml --redact --no-banner --exit-code 1 .` → `no leaks found`.
- [ ] **Step 5:** `bash scripts/install-hooks.sh`, then commit (the hook runs on this commit).

### Task 2: Extension build carries no instance host [security-critical]

**Files:**
- Modify: `extension/src/main.ts:15-24`, `extension/package.json` (`build` runs the check after `vite build`)
- Create: `extension/scripts/check-dist.mjs`, `extension/scripts/check-dist.test.mjs`

**Interfaces:**
- Produces: `node scripts/check-dist.mjs [--dist dist]`: exit 0 clean, 1 on a hit; reads `extension/.env` if
  present (local mode) and the private terms via `../scripts/check-private.mjs`'s exported term loader
  (`loadTerms(): {terms, skipped, sources}`, add this export in this task).

`main.ts`: `VITE_BASE_URL`, `VITE_USERNAME`, `VITE_PASSWORD` are read only when `import.meta.env.MODE ===
'development'`; in production `baseUrl` is `window.settings?.base_url` only. `check-dist.mjs` fails on: any
`https://<x>.church.tools` with `x !== 'xyz'`; any non-empty value of `VITE_BASE_URL`, `VITE_USERNAME`,
`VITE_PASSWORD` from a local `.env`; any private term. With no `.env` and no terms (CI) it checks the built-in
patterns and prints `CI mode: built-in patterns only`.

- [ ] **Step 1: Failing tests** in `check-dist.test.mjs` (temp `dist` folders): `host other than xyz fails`;
  `xyz placeholder passes`; `.env base URL value in a bundle fails`; `private term in a bundle fails, term not printed`.
- [ ] **Step 2:** `node --test scripts/check-dist.test.mjs` → FAIL.
- [ ] **Step 3:** Implement; change `main.ts`.
- [ ] **Step 4:** `cd extension && npm run build` → build succeeds and `check-dist` exits 0 **with the local `.env`
  present** (proves the fix); `npm test` → PASS.
- [ ] **Step 5:** Commit.

### Task 3: Test CA and FakeChurchTools, with ChurchTools contract cases

**Files:**
- Create: `typescript/tests/fakes/testCa.ts`, `typescript/tests/fakes/FakeChurchTools.ts`,
  `typescript/tests/fakes/FakeChurchTools.test.ts`, `typescript/tests/contract/cases/ct.cases.ts`,
  `typescript/tests/contract/cases/types.ts`, `typescript/tests/contract/fake.contract.test.ts`
- Modify: `typescript/package.json` (devDependency `undici`), `typescript/vitest.config.ts` (exclude
  `tests/contract/**/*.live.test.ts`)

**Interfaces:**
- Produces:
  - `makeTestCa(): { caPem: string; serverOptions(hostnames: string[]): { key: string; cert: string } }`
  - `trustTestCa(caPem: string): () => void` — adds the CA to `https.globalAgent.options.ca` and sets an `undici`
    global dispatcher with that CA; returns a restore function.
  - `class FakeChurchTools { static start(opts: { caServer: {key,cert}; token: string; pageSize?: number }): Promise<FakeChurchTools>; url: string /* https://127.0.0.1:<port> */; stop(): Promise<void>; calls(path?: string): number; resetCalls(): void; down: boolean; addPerson(p: { id: number; username: string; firstName?: string; lastName?: string }): void; addGroup(id: number, members: { personId: number; groupMemberStatus: string }[]): void; deleteGroup(id: number): void; addModule(key: string, id: number): void; addCategory(moduleId: number, c: { id: number; shorty: string; name: string }): void; setValues(moduleId: number, categoryId: number, values: { id: number; value: string }[]): void }`
  - `interface ContractCase<T> { name: string; run(target: T): Promise<void> }`
  - `interface CtTarget { client: ChurchToolsClientType; badTokenClient: ChurchToolsClientType; group: { id: number; activePersonId: number; waitingPersonId: number }; deletedGroupId: number; extensionKey: string; guestCategoryShorty: string; guestValueName: string; usernameFieldName: string }`
  - `export const ctCases: ContractCase<CtTarget>[]`

Shapes and status codes come from the real API: read `../ct-pass-store/extension/src/dev/fake-churchtools.ts` and
`src/ct/contract-cases.ts` there, and `node_modules/@churchtools/churchtools-client` for how `getAllPages` pages
(`page`, `limit`, `meta.pagination` with `current`, `limit`, `lastPage`, `total`). The fake checks
`Authorization: Login <token>` on every request and answers like ChurchTools on a bad token; when `down` is true it
destroys the socket.

Cases in `ct.cases.ts` (each asserts only what ct-radius relies on): `login token is accepted`; `bad login token is
refused the way createChurchToolsClient callers handle`; `getAllPages("/persons") returns meta.pagination.total
persons`; `persons carry a numeric id and a string username field`; `group members carry personId and
groupMemberStatus, including a waiting member`; `a deleted group answers what loadGroupsSnapshot treats as empty`;
`the extension module, its guest category and the guest value are read as ExtensionData reads them (value is a JSON
string)`; `the ctradius settings category is readable`.

- [ ] **Step 1: Failing tests:** `FakeChurchTools.test.ts`: `serves 3 pages of 25 persons with meta.pagination`;
  `refuses a request without the Login header`; `counts calls per path`; `down destroys the connection`.
  `fake.contract.test.ts`: runs every `ctCases` entry against a seeded fake (one `it` per case, name = case name).
- [ ] **Step 2:** `npx vitest run tests/fakes tests/contract/fake.contract.test.ts` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Same command → PASS; `npm test` → all PASS; `npx tsc --noEmit` clean.
- [ ] **Step 5:** Commit.

### Task 4: FakeBackend with backend contract cases [security-critical]

**Files:**
- Create: `typescript/tests/fakes/FakeBackend.ts`, `typescript/tests/fakes/FakeBackend.test.ts`,
  `typescript/tests/contract/cases/backend.cases.ts`
- Modify: `typescript/tests/contract/fake.contract.test.ts`, `typescript/tests/contract/cases/types.ts`

**Interfaces:**
- Consumes: `makeTestCa`, `trustTestCa`, `ContractCase` (Task 3); `PassStoreBackendClient`, `createMachineToken`,
  `CT_GROUPS.PROBLEM_TYPE_BASE` (existing).
- Produces:
  - `class FakeBackend { static start(opts: { caServer: {key,cert}; audience: string }): Promise<FakeBackend>; url: string; stop(): Promise<void>; calls(): number; down: boolean; addMachineClient(c: { id: string; publicKey: crypto.KeyObject; permissions: string[] }): void; setEntry(personId: number, secondaryPwd: string): void; removeEntry(personId: number): void; knownPerson(personId: number): void }`
  - `interface BackendTarget { backendUrl: string; clientId: string; key: crypto.KeyObject; unknownKey: crypto.KeyObject; noPermissionClientId: string; noPermissionKey: crypto.KeyObject; personWithEntry: number; personWithoutEntry: number; unknownPersonId: number; signRaw(claims: { aud?: string; expSecondsFromNow?: number }): Promise<string> }`
  - `export const backendCases: ContractCase<BackendTarget>[]`

The fake verifies tokens as ct-pass-store does (read `../ct-pass-store/backend/src/Application/Auth/MachineTokens.php`):
EdDSA, `kid`/`iss`/`sub` = client id, `aud` equal to its `audience` (trailing slash ignored), lifetime ≤ 300 s,
`entries:read` required. Problem answers use `application/problem+json` and `CT_GROUPS.PROBLEM_TYPE_BASE + slug`;
use the backend's real slugs and statuses for each refusal (read them from the PHP source, not guessed).

Cases: `existing entry returns a non-empty base64 secondaryPwd`; `person without entry → undefined
(entry-not-found)`; `unknown person → undefined (person-not-found)`; `unknown key → BackendError, never undefined`;
`wrong aud → BackendError`; `expired token → BackendError`; `client without entries:read → BackendError`. A guard
case in `FakeBackend.test.ts`: `only entry-not-found and person-not-found map to undefined` — loops over every slug
the fake can answer and asserts all others throw.

- [ ] **Step 1: Failing tests** (`FakeBackend.test.ts` for the fake itself plus the guard; `backendCases` added to
  `fake.contract.test.ts`).
- [ ] **Step 2:** `npx vitest run tests/fakes tests/contract/fake.contract.test.ts` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Same → PASS; `npm test`, `npx tsc --noEmit` clean.
- [ ] **Step 5:** Commit.

### Task 5: Parity guards: password policy and encryption sample

**Files:**
- Create: `typescript/tests/parity/password-policy-cases.json` (copy), `typescript/tests/parity/SOURCES.json`,
  `typescript/tests/parity/passwordPolicy.test.ts`, `typescript/tests/parity/encryption-sample.json`,
  `typescript/tests/parity/encryptionSample.test.ts`, `typescript/scripts/make-encryption-sample.php`

**Interfaces:**
- Produces: `SOURCES.json`: `{ "<file>": { "source": "shared/password-policy-cases.json", "sha256": "<hex>" } }`
  (path relative to `CT_PASS_STORE_DIR`); `encryption-sample.json`: `{ "keyFile": "<repo path of the committed test
  private key>", "plaintext": "<invented>", "ciphertext": "<base64>", "madeWith": "backend/src/Infrastructure/Crypto/RsaPasswordCipher.php" }`.
  Task 11 reads both to compare with the live source.

The backend encrypts entries itself (`RsaPasswordCipher`, RSA-OAEP SHA-256, MGF1 SHA-256, base64) with the instance's
public key, so a per-run key is impossible. Instead: `make-encryption-sample.php` (run with
`php -d include_path=… typescript/scripts/make-encryption-sample.php <ct-pass-store dir> <public key PEM> <plaintext>`)
requires `$dir/backend/vendor/autoload.php` and encrypts with the backend's own `RsaPasswordCipher` (wire it as the
backend's tests do), printing the ciphertext. Use the committed test key pair
`typescript/tests/ct-groups/fixtures/keys/privateKey1.pem` (byte-identical to ct-pass-store's test key); plaintext
invented, from `ALLOWED_CHARS` only. Run it once now, commit the output. Nothing is written into ct-pass-store.

`passwordPolicy.test.ts`: every case in the copy is checked against `isAllowedString`/`getInvalidChars` (and the
extension's `passwordProblems`, imported by relative path); the five non-ASCII "too-long" cases are compared on
`isAllowedString` only (ct-radius refuses non-ASCII first) — say so in the test. `encryptionSample.test.ts`:
`CtPasswordService.decryptPwd(sample.ciphertext)` with the test key returns `sample.plaintext`.

- [ ] **Step 1: Failing tests** (both files).
- [ ] **Step 2:** `npx vitest run tests/parity` → FAIL.
- [ ] **Step 3:** Copy the case file, write `SOURCES.json` (sha256 of the source), write and run the PHP script,
  commit its output into `encryption-sample.json`.
- [ ] **Step 4:** `npx vitest run tests/parity` → PASS.
- [ ] **Step 5:** Commit.

### Task 6: Config and startup guards [security-critical]

**Files:**
- Create: `typescript/tests/guards/configs.test.ts`

Assertions, each its own `it`: `setup/config.json and setup/config-reference.jsonc have no key that is a secret`
(the secret names are those `Config` reads from the env file: collect them from the schemas, e.g. `apiToken`,
`*Password`, `*Pwd`) and no value matching gitleaks-like patterns; `setup/var.env holds only placeholders` (every value
is one of the placeholder strings now in the file; a new real-looking value fails); `setup/docker-compose.yml has no
inline secret` (no `environment:` entry for a secret name with a value; secrets only via `env_file`);
`an unencrypted machine key is refused at startup`; `an unencrypted decryption key is refused`;
`NODE_TLS_REJECT_UNAUTHORIZED=0 is refused by CtGroupsModule`. Reuse existing fixtures; where one of the startup
refusals is already tested elsewhere, assert it here anyway via the public constructor (the guard file is the list).

- [ ] **Step 1:** Write the tests. **Step 2:** `npx vitest run tests/guards` → PASS expected for existing behavior;
  for each test, temporarily break the rule locally (not committed) and see it FAIL. **Step 3:** Commit.

### Task 7: The login path end to end, with the secret-in-log guard

**Files:**
- Create: `typescript/tests/e2e/fakeServices.ts`, `typescript/tests/e2e/fakeServices.test.ts`
- Modify: `freeradius-configs/tests/run-eap-tests.sh`, `freeradius-configs/tests/README.md`,
  `freeradius-configs/tests/fake-ct-radius.sh` (unchanged behavior)

**Interfaces:**
- Consumes: `FakeChurchTools`, `FakeBackend`, `makeTestCa` (Tasks 3–4), `encryption-sample.json` key (Task 5).
- Produces: `npx tsx tests/e2e/fakeServices.ts --dir <dir>` (from `typescript/`): starts both fakes, writes
  `<dir>/config.json`, `<dir>/var.env`, `<dir>/ca.pem`, keys, `<dir>/sentinels.json` (every secret value used), and
  `<dir>/control.url` (plain `http://127.0.0.1:<port>`), then runs until SIGTERM. Control endpoints:
  `POST /set-password {"personId":n,"password":s}`, `POST /down {"service":"ct"|"backend","down":bool}`,
  `GET /calls` → `{"ct":{"/persons":n,…},"backend":n}`, `POST /reset-calls`.
- `run-eap-tests.sh [--real]`: without the flag, today's 12 scenarios with `fake-ct-radius.sh`; with `--real`, builds
  `typescript/` (`npm run build`), starts `fakeServices.ts`, and replaces the exec command with
  `env NODE_EXTRA_CA_CERTS=<dir>/ca.pem /usr/bin/node <repo>/typescript/dist/index.js --log <dir>/authorize.log
  --config <dir>/config.json --env <dir>/var.env`.

Seeded data (invented names): member `anna.test` in a configured group with VLAN 42; member `ben.test` without VLAN;
guest `<prefix>gast1` valid, `<prefix>gast2` expired, `<prefix>gast3` with a VLAN not in `allowedVlans`. Every
secret (`CT_API_TOKEN`, key passphrases, the member and guest passwords) is a distinct sentinel from
`sentinels.json`.

Real-mode scenarios, each with the exact expected result and attribute lines (match whole lines, e.g.
`^\s*Tunnel-Private-Group-Id:0 = "42"$`, not a loose grep — also tighten the existing scenarios this way):
1. member accepted with VLAN 42; 2. member without VLAN accepted, no Tunnel attributes; 3. wrong password rejected;
4. unknown user rejected, then again within the TTL: `/calls` shows no new `/persons` call; 5. guest accepted;
6. expired guest rejected; 7. guest with a disallowed VLAN rejected; 8. password changed via `/set-password` →
accepted after the cache retry; 9. ChurchTools down with a snapshot present → accepted, and the authorize log has an
`error` line; 10. backend down → rejected, exec under the limit; 11. `dist/index.js refresh` fills the snapshot, then a
login of a member makes no `/persons` call.

After each real scenario: the authorize log has at least one ct-radius line for it (guards against silently running
the fake script). After all: every exec duration (from FreeRADIUS' debug log or the script's own timing wrapper)
is < 8 s, the slowest is printed; then every file in `<dir>` and the FreeRADIUS log is searched for each sentinel and
for the NT hash of each password sentinel — any hit fails and prints only the sentinel's name.

- [ ] **Step 1: Failing test** `fakeServices.test.ts`: `writes config, env, ca and sentinels; control endpoints change
  state`.
- [ ] **Step 2:** `npx vitest run tests/e2e` → FAIL. **Step 3:** Implement the launcher and `--real` mode.
- [ ] **Step 4:** `bash freeradius-configs/tests/run-eap-tests.sh` → `All 12 scenarios passed.`;
  `bash freeradius-configs/tests/run-eap-tests.sh --real` → `All 11 real scenarios passed.` and the slowest exec
  printed; then plant a sentinel in a log line locally (not committed) and see the guard FAIL.
- [ ] **Step 5:** Commit.

### Task 8: Tighten the existing unit tests

**Files:** existing tests under `typescript/tests/` (authorize tests of `CtGroupsModule`, `CtGuestsModule`,
`authenticateUser`, cache and lock tests).

- Assertions on accept/reject paths check the exact `RadiusResponse` output (stdout lines), not only that a method ran.
- Every test that creates files or folders removes them in `afterEach` (use `fs.mkdtempSync` under `os.tmpdir()`).
- Real waits (`setTimeout` promises, `sleep`) become `vi.useFakeTimers()` where the code under test allows it; list
  the ones that can't, with the reason, in the report.

- [ ] **Step 1:** List the weak assertions, file leaks and sleeps (`grep` for `toHaveBeenCalled()`, `mkdtemp`/`writeFile`
  without cleanup, `setTimeout`). **Step 2:** Fix them. **Step 3:** `npm test` → PASS, count of tests not lower than
  before; `git status` clean after the run (no leaked files in the repo). **Step 4:** Commit.

### Task 9: Extension view tests

**Files:**
- Create: `extension/tests/views/GuestForm.test.ts`, `extension/tests/views/GuestEditView.test.ts`,
  `extension/tests/setup.ts`
- Modify: `extension/package.json` (devDependencies `@vue/test-utils`, `jsdom`), `extension/vitest.config.ts`
  (`environment: 'jsdom'` for `tests/views/**`, Vuetify inlined, `setupFiles`)

Tests: `VLAN field hidden when allowedVlans is empty`; `VLAN field required when vlanRequired`; `VLAN field clearable
when not required`; `VLAN pre-filled only with an offered VLAN`; `password with a refused character shows the allowed
characters and disables Save`; `saving without VLAN emits a guest without assignedVlan`; `editing keeps the local
validity times unchanged` (TZ Europe/Berlin, a DST date); `generated username and password pass the form's check`.
Mount with a real Vuetify instance; ChurchTools calls of the views are stubbed at the module boundary.

- [ ] **Step 1:** Write the tests. **Step 2:** `cd extension && npm test` → new tests FAIL only where setup is missing,
  then PASS after setup. **Step 3:** `npm run build` still passes `check-dist`. **Step 4:** Commit.

### Task 10: CI workflows and their local check

**Files:**
- Create: `.github/workflows/ct-radius.yml`, `.github/workflows/extension.yml`, `.github/workflows/secrets.yml`,
  `docs/testing.md`
- Modify: `README.md` (link to `docs/testing.md`)

Mirror `../ct-pass-store/.github/workflows/extension.yml` (read it): `permissions: contents: read`, actions pinned as
in Global Constraints, `persist-credentials: false`, concurrency per ref with cancel.
- `ct-radius.yml` (push/PR on `typescript/**`, `freeradius-configs/**`, `setup/**`, `extension/src/guests/**`, the
  workflow): Node 24, `npm ci`, `npx tsc --noEmit`, `npm test -- --run`, `npm run build`, install `eapoltest`, run
  `run-eap-tests.sh` and `run-eap-tests.sh --real`, `npm audit --audit-level=high`.
- `extension.yml` (push/PR on `extension/**`, `typescript/src/types/**`, the workflow): `npm ci`, typecheck
  (`npx vue-tsc --noEmit` or the project's `tsc` step), `npm test`, `npm run build` (includes `check-dist`),
  `npm audit --audit-level=high`.
- `secrets.yml` (every push/PR): gitleaks pinned with checksum over the whole history (`fetch-depth: 0`,
  `--config .gitleaks.toml --redact --exit-code 1`), `node --test scripts/check-private.test.mjs`, and
  `node scripts/check-private.mjs --range <base>..<head>` (or `--all` when there's no base), as ct-pass-store does.

`docs/testing.md`: the layers, what runs where (CI vs by hand), how to install the hook, how to run the end-to-end
script, how to run the contract run (Task 11), "one contract run per instance at a time".

- [ ] **Step 1:** Write the workflows. **Step 2:** Run every `run:` step of each job locally in a clean clone of the
  branch (`git clone . "$TMPDIR/ci-check"`), or with `act` if installed; all green. **Step 3:** Commit. The report
  states plainly that the workflows have not yet run on GitHub.

### Task 11: Contract run against the test instance [security-critical]

**Files:**
- Create: `typescript/vitest.contract.config.ts`, `typescript/scripts/contract.sh`,
  `typescript/tests/contract/live/setup.ts`, `setup.unit.test.ts`, `redact.ts`, `redact.unit.test.ts`,
  `cleanup.ts`, `cleanup.unit.test.ts`, `sandbox.ts`, `instance.ts`, `ct.live.test.ts`, `backend.live.test.ts`,
  `parity.live.test.ts` (all under `typescript/tests/contract/live/`)
- Modify: `typescript/package.json` (`"test:contract": "bash scripts/contract.sh"`), `typescript/vitest.config.ts`
  (unit tests in `live/*.unit.test.ts` run in `npm test`; `*.live.test.ts` excluded), `.gitignore`
  (`typescript/tests/contract/fixtures/`)

**Interfaces:**
- Consumes: `ctCases`, `backendCases`, `CtTarget`, `BackendTarget` (Tasks 3–4); `SOURCES.json`,
  `encryption-sample.json`, `make-encryption-sample.php` (Task 5).
- Produces: `missingPrerequisites(env, deps): string[]`; `loadContractEnv(env, deps): ContractEnv`;
  `redact(text: string, secrets: string[]): string` and `redactError(e: unknown, secrets: string[]): string`;
  `class Cleanup { add(label: string, fn: () => Promise<void>): void; run(): Promise<string[] /* failures */> }`;
  `startSandbox(opts): Promise<{ url: string; jwtSecret: string; stop(): Promise<void> }>`.

Read `../ct-pass-store/extension/tests/contract/{setup,redact,cleanup,backend-sandbox,instance,ct-session}.ts` and
`extension/docs/development.md` ("Contract tests") first; follow them, adapted.

- `contract.sh`: resolves `CT_PASS_STORE_DIR`; reads `CT_API_URL`/`CT_API_TOKEN` from its `backend/phpunit.xml`
  without printing (e.g. `php -r` or a small Node reader writing to the child's env only) and execs
  `npx vitest run --config vitest.contract.config.ts`.
- `setup.ts`: `missingPrerequisites` lists **all** of: `CT_API_URL` (as `https://<instance>/api`), `CT_API_TOKEN`,
  the fixtures folder and its files, `$CT_PASS_STORE_DIR/backend/vendor`, `php` on `PATH`, sandbox support for
  `CPS_SANDBOX_MACHINE_CLIENTS` (grep the sandbox source for the name), and "first normal fixture user already has a
  backend entry" (checked through the sandbox at start). Vitest `globalSetup` throws with the list before any case.
- `redact.ts`: replaces the token, the instance host, the backend URL, fixture user names and any `Login …`/`Bearer …`
  header value with placeholders; `redactError` handles axios-shaped errors (`config.headers`, `request`, `response`).
  All output of the live tests goes through it (wrap `console` in setup).
- `sandbox.ts`: starts `php -S 127.0.0.1:<free port> $CT_PASS_STORE_DIR/extension/tests/contract/sandbox/router.php`
  with `CPS_SANDBOX_BACKEND_DIR`, `CPS_SANDBOX_CACHE_DIR` (fresh dir under `$TMPDIR/ct-radius-sandbox-*`),
  `CPS_SANDBOX_CT_API_URL`/`_TOKEN`, `CPS_SANDBOX_CORS_ORIGIN=https://ct.example`, dummy
  `CPS_SANDBOX_OAUTH_CLIENT_ID`/`_SECRET`, a random `CPS_SANDBOX_JWT_SECRET`, and `CPS_SANDBOX_MACHINE_CLIENTS` with
  two clients made for this run: one with `["entries:read"]`, one with `[]` (public keys in the format `keygen`
  prints for registration). Waits for readiness as ct-pass-store's `backend-sandbox.ts` does; kills PHP and deletes
  the dir on stop and on process exit.
- Routing: `backendUrl` is read from the instance's ct-pass-store `settings` value at run time; `vi.stubGlobal('fetch')`
  sends requests for that origin to the sandbox (`http://127.0.0.1:<port>`, same path, headers kept); everything else
  goes to the real `fetch`. `PassStoreBackendClient` is constructed with the real `backendUrl` so `aud` matches.
- `instance.ts`: removes leftovers named `ct-radius contract test` first; creates the extension module (key
  `ctradius`) with its guest and `ctradius` categories if missing (if the API can't create the module, the
  prerequisite check says "install the ct-radius extension on the instance" and stops), recording only what it
  created; a temporary group with the first normal fixture user active and the second (or the admin fixture user)
  `waiting`, created and deleted the way ct-pass-store's `createTempGroup` does; a temporary guest value named
  `ct-radius contract test`; the first normal fixture user's entry written through the sandbox with a minted user
  token (claims as `BackendSandbox.mintToken`), deleted in cleanup.
- `ct.live.test.ts` / `backend.live.test.ts`: build `CtTarget` / `BackendTarget` from the instance and sandbox and run
  `ctCases` / `backendCases` (one `it` per case). `existing entry` on the instance checks shape only (base64, decodes
  to key-size bytes); the encryption format is covered by `parity.live.test.ts`.
- `parity.live.test.ts`: the committed password-policy copy matches its source's sha256 (`SOURCES.json`); a fresh
  ciphertext from `make-encryption-sample.php` with the test public key decrypts with `CtPasswordService` to the
  sample plaintext (RSA-OAEP is randomized: compare by decrypting, not bytes).
- Measurements printed (redacted) at the end: full refresh duration (`loadGroupsSnapshot` + `loadGuestsSnapshot` with
  a config of the temp group), person count, ChurchTools' answer to a bad `Login` token (status and error shape).
- `afterAll`: `Cleanup.run()` always; failures listed; deletes the entry, the guest value, the group, and only the
  module/categories this run created.

- [ ] **Step 1: Failing unit tests** (no network, no credentials): `setup.unit.test.ts` — `lists every missing
  prerequisite at once`, `rejects a non-https CT_API_URL`, `reports an existing entry of the fixture user`;
  `redact.unit.test.ts` — `token, host, backend URL and names are replaced`, `axios-shaped error with Authorization
  header is redacted`; `cleanup.unit.test.ts` — `every step runs even if an earlier one throws`, `leftovers are removed
  before creating`.
- [ ] **Step 2:** `npx vitest run tests/contract/live` → FAIL. **Step 3:** Implement.
- [ ] **Step 4:** `npm test` → PASS; `CT_PASS_STORE_DIR=/nonexistent npm run test:contract` → aborts listing the
  missing items, exit ≠ 0.
- [ ] **Step 5: The live run** (allowed by the owner):
  `CT_PASS_STORE_DIR=../ct-pass-store-sandbox-mc npm run test:contract`. If the worktree doesn't
  yet have `CPS_SANDBOX_MACHINE_CLIENTS` committed, the prerequisite check says so: report it as blocked on
  ct-pass-store and stop this step (don't work around it). On a run: all cases pass, cleanup reports no failures,
  measurements printed; then confirm on the instance (read only) that no `ct-radius contract test` object is left.
  Record the measurements in the report, redacted.
- [ ] **Step 6:** Update `docs/testing.md` (contract section: what it needs, what it does on the instance, one run at a
  time, the crash leftover and how to delete it). Commit.
