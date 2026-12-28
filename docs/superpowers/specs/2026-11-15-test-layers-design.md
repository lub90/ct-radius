# Test layers for ct-radius (Design)

> **Superseded in part:** the credentials of the contract runs (`2026-11-21-contract-credentials-design.md`). Current state:
> `docs/testing.md`.

> Status: draft for approval, 2026-11-15. Branch `feature/backend-cleanup`. Follows the review of tests and
> architecture after the "fewer ChurchTools calls" and "guest fixes" work.

## Intent

The owner's words: test layers "should protect me from failures towards the customers (it's not working again) and
security breaches". A customer here is a church member or guest whose WiFi login fails, or an admin whose guest
can't log in. A breach is a leaked secret (ChurchTools token, key passphrase, a password, a test user's name or the
test instance's host), a login accepted that should be refused, or an unsafe setting that ships unnoticed.

Every layer below exists because it catches one of these; layers that don't are left out ("only if it matters").

## Goals

1. Every push runs, on GitHub, all tests that need no credentials, and a red run means something a customer or an
   admin would notice, or a security rule, is broken.
2. The fakes the tests use behave like the real ChurchTools and the real ct-pass-store backend, and a run by hand
   against the test instance proves it.
3. The whole login path (FreeRADIUS → ct-radius → ChurchTools/backend) is tested with the real ct-radius build, in
   CI, within the time FreeRADIUS gives it.
4. No credential, test user name or instance host ever reaches GitHub, and the check runs before a commit exists.

## Non-goals

- Tests against the production instance or any instance other than the owner's test instance.
- Credentials in CI (GitHub secrets). The contract run stays by hand.
- Real phones, access points or the Docker image in CI (the image build may come later; see "Later").
- Load tests.
- Browser (Playwright) tests now; see Approaches.

## Anti-goals (a failure even if every test is green)

- A test run that silently skips the contract or login layer and still reports success.
- A credential or private name in the repo, a test log, CI output, or a recorded fixture.
- A contract run that changes the test instance's settings or leaves objects behind.
- Any change to the ct-pass-store repo beyond the one already requested there (see Constraints).

## Constraints (owner's decisions)

- **CI on GitHub** runs unit, fake-contract, login (FreeRADIUS) and guard tests. **Contract tests against the test
  instance run by hand**, before a release.
- **Credentials come from the same source as ct-pass-store's contract tests**, nothing new:
  `CT_API_URL` and `CT_API_TOKEN` read from ct-pass-store's local `backend/phpunit.xml`, test users from its gitignored
  `backend/tests/Contract/fixtures/`. They are passed only into the test process; never into a file, `.env`, a shell
  history or the output. No password is ever an environment variable.
- **The backend in the contract run is ct-pass-store's local sandbox** (option A): `php -S 127.0.0.1:<port>
  ../ct-pass-store/extension/tests/contract/sandbox/router.php`, started by ct-radius's test code, with a fresh
  Ed25519 machine-client key per run that lives only in memory and is handed to the sandbox through
  `CPS_SANDBOX_MACHINE_CLIENTS`. The deployed backend of the test instance is never called. Nothing is registered on
  the instance.
- **The ct-pass-store repo is not changed by this work.** The one change ct-radius needs there
  (`CPS_SANDBOX_MACHINE_CLIENTS`, documented as an interface ct-radius uses) is being made by that repo's own agent
  on its own branch. ct-radius's contract run depends on it; everything else here doesn't.
- The test instance's `settings.backendUrl` already exists, so no `backendUrl` override is needed: the contract run
  reads it at run time, uses it as `aud`, and routes that origin to the sandbox in test code. It is never written
  into a ct-radius file.
- Branch `feature/backend-cleanup`; nothing is merged or pushed without the owner.
- **The builder may run the contract run against the test instance** once it's built (owner, 2026-11-15). Until
  ct-pass-store's `CPS_SANDBOX_MACHINE_CLIENTS` change is cherry-picked onto its `feature/backend-cleanup`, the run
  uses that repo's worktree with the change through `CT_PASS_STORE_DIR` (read only). No other live call.
- **The test instance (owner's answers):** the ct-radius extension module is not installed permanently there; it is
  reinstalled for tests again and again, so the contract run may set it up itself. The service user behind
  `CT_API_TOKEN` may create and delete groups, set members to `waiting`, and write guest values.

## Approaches

**For the fakes and their contract (chosen: A).**

- **A. Fakes as local HTTP servers, contract cases written once.** `FakeChurchTools` and `FakeBackend` are small
  `node:http` servers on 127.0.0.1. ct-radius's real `ChurchToolsClient` (paging, `Authorization: Login`, timeouts)
  and real `fetch` (`redirect: "error"`, content types) talk to them. The same case file runs against the fakes in
  every `npm test` and against the test instance in `npm run test:contract`. Trades: a bit more fake code; in return
  the client library's paging and headers are tested too, and a fake that drifts from ChurchTools fails the contract
  run. This is the pattern ct-pass-store uses.
- B. Fakes at the object level (a stub `ChurchToolsClient` object, as the unit tests do today with `vi.mock`). Cheaper,
  but paging, headers and error shapes of the real library are never exercised, and those are where "it's not
  working again" came from. Kept for unit tests, not as the contract layer.
- C. Recorded answers replayed (VCR). Fast, but recordings go stale silently and carry real data that must be
  scrubbed. Dropped.

**For the full login path (chosen: A).**

- **A. The existing FreeRADIUS script, with the real built ct-radius** (`node dist/index.js`) instead of
  `fake-ct-radius.sh`, against `FakeChurchTools` and `FakeBackend`. Proves the configs, the exec call, the answer
  format, the VLAN attributes and the time budget together.
- B. Only call `dist/index.js` from a Node test, without FreeRADIUS. Cheaper, but misses the unlang and cache config,
  which have already broken twice (Auth-Type, VLAN in outer.session-state). Dropped as the only layer; it remains a
  quick check inside A's suite.

**For the extension UI (chosen: view tests, no Playwright now).**

- **View tests** with `@vue/test-utils` and Vuetify on `GuestForm.vue` and the create/edit views: the extension's
  real risk is a form that saves a guest ct-radius rejects, and that lives in the form logic.
- Playwright needs the extension to run in a browser against a ChurchTools; the extension has no demo or fake mode
  today, so it would first need one. Its extra catch over view tests is small (routing, the ChurchTools page shell).
  Not built now; reconsider when the extension gets a demo mode.

## Design

### Layer 1: Unit tests (exist; tightened)

The 497 ct-radius tests and 16 extension tests stay. Fold in the deferred review minors that make them weaker than
they look:

- Weak assertions (checking that something was called, not with what) on the reject/accept paths of
  `CtGroupsModule`, `CtGuestsModule` and `authenticateUser`: assert the exact `RadiusResponse` text.
- Temporary files and folders created by tests are removed in `afterEach` (cache files, lock files, key files).
- Real `sleep`s in tests become fake timers where the code allows it.

### Layer 2: Fakes checked by contract cases

- `typescript/tests/fakes/FakeChurchTools.ts` and `FakeBackend.ts`: HTTP servers with an in-memory state (persons,
  groups and members, custom modules, categories, values; backend entries and machine clients) and a call counter
  per endpoint (used by layer 3 to prove "no ChurchTools call on a cached login").
- `typescript/tests/contract/ct.cases.ts` and `backend.cases.ts`: the cases, each a function that gets a "target"
  (fake or real) and asserts only what ct-radius relies on:
  - ChurchTools: a valid login token is accepted with `Authorization: Login`, an invalid one gives the error ct-radius
    handles; `/persons` through `getAllPages` returns every person over more than one page; the person fields the
    loader reads (id, username) have the expected types; `/groups/{id}/members` gives `personId` and
    `groupMemberStatus`; a deleted group answers the way `loadGroupsSnapshot` treats as "empty group"; the custom
    module by key, its categories and values (value as a JSON string) as `ExtensionData` reads them; the `ctradius`
    settings category for the guest prefix.
  - Backend: an existing entry comes back in the shape `PassStoreBackendClient` decodes; `entry-not-found` and
    `person-not-found` with their full type URIs and `application/problem+json`; a token signed with an unknown key,
    with a wrong `aud`, expired, or from a client without `entries:read` is refused with the problem type ct-radius
    maps to "backend refused us" (an error, never "no password").
- `npm test` runs the cases against the fakes. `npm run test:contract` runs the same cases against the test instance
  and the sandbox (layer 4).

### Layer 3: The login path, end to end (CI)

- `freeradius-configs/tests/run-eap-tests.sh` gets a mode that runs `typescript/dist/index.js` (built first) with a
  test `config.json` and `var.env` pointing at `FakeChurchTools` and `FakeBackend`, started by the script on free
  local ports. The `fake-ct-radius.sh` mode stays for the FreeRADIUS-only scenarios.
- Scenarios that a customer would notice, each with its expected FreeRADIUS result and attributes:
  member accepted with their VLAN; member without VLAN accepted with none; wrong password rejected; unknown user
  rejected, and the second attempt within 15 min makes **no** ChurchTools call (fake counter); guest accepted; expired
  guest rejected; guest with a VLAN outside `allowedVlans` rejected; password changed in the backend → accepted after
  the cache retry; ChurchTools down with a snapshot present → still accepted, error logged; backend down → rejected
  within the budget; refresh job (`dist/refresh.js`) fills the snapshot, then a login uses it without a person
  reload.
- Timing: the script records how long each ct-radius exec took and fails if any exceeds 8 s (the exec kill is 10 s;
  the 6 s login budget plus Node start must stay under it). The slowest exec is printed.
- The EAP result check matches exact attribute lines (not a loose grep), fixing the deferred minor.

### Layer 4: Contract run against the test instance (by hand)

- `npm run test:contract` in `typescript/`. Prerequisites, all checked before the first test; a missing one aborts the
  run with a list of **everything** missing (never "passed"):
  - `CT_API_URL`, `CT_API_TOKEN` in the environment (a small script `scripts/contract.sh` reads them from
    `../ct-pass-store/backend/phpunit.xml`, or `CT_PASS_STORE_DIR`, and starts the run with them; it prints neither);
  - the fixtures folder of ct-pass-store (or `CT_FIXTURES_DIR`);
  - `../ct-pass-store/backend/vendor`, the `php` command, and the sandbox's support for `CPS_SANDBOX_MACHINE_CLIENTS`
    (checked by starting the sandbox once and calling it with the run's key).
- **The extension module:** if the ct-radius custom module (its extension key) with the guest category and the
  `ctradius` settings category is missing, the run creates what is missing, the way an install of the extension does,
  and removes only what it created at the end. If ChurchTools' API can't create the module itself, the prerequisite
  check says to install the extension (upload the release zip) and stops. *(Builder's call: verify against the
  instance which way applies.)*
- What it does on the instance: creates a temporary group named "ct-radius contract test" with fixture users as
  members (one active, one `waiting`), and temporary guest values with that name in the guest category; reads them
  through the cases; deletes them in `afterAll`, also after a failure, and removes leftovers of that name from a
  crashed run first. It never writes the instance's ct-pass-store `settings` or `access`.
- **The "entry found" case (owner approved):** a user token for the first normal fixture user is minted with the
  sandbox's per-run `JWT_SECRET`, with the same claims `POST /v1/auth/token` issues (as ct-pass-store's
  `BackendSandbox.mintToken` does); the sandbox gets dummy `CPS_SANDBOX_OAUTH_CLIENT_ID`/`_SECRET` values. Through
  the sandbox the run writes that user's entry and deletes it in `afterAll`. If the user already has an entry, the run
  refuses to start (as ct-pass-store's run does), with a message saying which fixture user's entry to delete. After a
  crash the entry stays and both repos refuse their next run until it is deleted; accepted by the owner.
- **Encryption round trip** *(settled while planning: the backend encrypts entries itself with the instance's public key from its settings, `RsaPasswordCipher`, so a run key pair is impossible and the fallback below applies; see the plan, Task 5)*: the entry's `secondaryPwd` is encrypted with ct-pass-store's own encryption code (imported
  read-only from `CT_PASS_STORE_DIR`) for a key pair made for this run, and ct-radius' `CtPasswordService` must decrypt
  it with that run key. This catches a change of the encryption format that the fakes would miss. *(Designer's call;
  if the backend checks the ciphertext against the instance's public key so a run key can't be used, the builder
  falls back to a committed sample — ciphertext, run key, plaintext, made once with ct-pass-store's code — that CI
  decrypts and the contract run regenerates and compares; it never writes the instance's settings.)*
- One contract run per instance at a time, also against ct-pass-store's own runs (shared fixture users). No lock;
  documented.
- It prints the measurements the open items need: how long a full refresh of persons and groups took, the person
  count, and how ChurchTools answered a bad `Login` token.
- Output redaction: before anything is printed or written, the token, the instance host, the backend URL and fixture
  user names are replaced (same idea as ct-pass-store's `tests/contract/redact.ts`). Recorded answers (only with an
  explicit `CT_CONTRACT_RECORD=1`) go to a gitignored folder with mode 600, sanitized.

### Layer 5: Guard tests (security; in CI)

Static or cheap checks that a rule still holds:

- **No secret in logs.** Layer 3 runs with sentinel values for the ChurchTools token, key passphrases, a user password
  and a guest password; after the run, every ct-radius log line and the FreeRADIUS log are searched for each sentinel
  (and its NT hash); any hit fails.
- **Password character set parity.** ct-radius' `isAllowedString` set and the extension's generator/check agree (one
  source today; the guard keeps it so). A copy of ct-pass-store's `shared/password-policy-cases.json` is committed
  with its source path and SHA-256; CI runs ct-radius' check against it; the contract run (where `../ct-pass-store`
  exists) fails if the copy differs from the source.
- **Problem types.** The backend problem types ct-radius maps (`entry-not-found`, `person-not-found`, the auth
  refusals) are listed once in code; a guard asserts that only those two mean "no password" and every other type is
  an error.
- **Configs.** `setup/config.json` and `setup/config-reference.jsonc` contain no secret-shaped values (secrets come
  only from `var.env`); `setup/var.env` holds only placeholders; the docker-compose file has no inline secret; a
  private key that isn't encrypted is refused at startup; `NODE_TLS_REJECT_UNAUTHORIZED=0` is refused.
- **Extension build.** Today `extension/src/main.ts` falls back to `VITE_BASE_URL` from the local `.env` in production
  too, so every built zip carries the developer's instance host (never on GitHub: `dist/` and `releases/` are
  gitignored). Fix: `VITE_BASE_URL`, `VITE_USERNAME`, `VITE_PASSWORD` are read only in development mode. The guard
  after `npm run build`: in CI, `dist/` contains no `*.church.tools` host other than the `.env-example` placeholder and
  no `VITE_USERNAME`/`VITE_PASSWORD`/`VITE_BASE_URL` value; locally (pre-commit and the contract run) it also checks
  for the values of the local `.env` and every private term. A guard that finds nothing to compare against says so
  and fails, never passes empty.
- **Dependencies.** `npm audit --audit-level=high` in both packages.

### Layer 6: View tests (extension; in CI)

`@vue/test-utils` with Vuetify, in the extension's vitest setup:

- The VLAN field is hidden when `allowedVlans` is empty, shown and required per `vlanRequired`, clearable when not
  required, pre-filled only with an offered VLAN.
- A password with a refused character shows the message naming the allowed characters, and Save stays disabled.
- Saving a guest without VLAN sends no `assignedVlan`; saving an edit keeps the local validity times unchanged.
- Generated username and password pass the form's own check.

### CI and the leak protection

- `.github/workflows/ct-radius.yml` (paths `typescript/**`, `freeradius-configs/**`, `setup/**`, the workflow):
  Node 24 (as the Docker image), `npm ci`, `tsc`, `npm test` (layers 1, 2, 5), build, layer 3 (installs FreeRADIUS
  3.2 and `eapoltest` from Ubuntu 24.04), `npm audit`.
- `.github/workflows/extension.yml` (paths `extension/**`, the shared `typescript/src` files it imports, the
  workflow): `npm ci`, typecheck, tests (layers 1, 6), build plus the dist guard, `npm audit`.
- `.github/workflows/secrets.yml` (every push): gitleaks with pinned version and checksum over the whole history, and
  the tests of the pre-commit check.
- As in ct-pass-store: `permissions: contents: read`, every action pinned by full commit SHA, `persist-credentials:
  false`, concurrency per ref.
- `.gitleaks.toml`: default rules plus one exception per committed test value, each with its reason (the test PEM
  keys by path; the invented "Blub…" test passwords by path and exact value). The 12 current findings were checked:
  all are test material, none is a real value.
- **Pre-commit hook** (`.githooks/pre-commit`, installed by `scripts/install-hooks.sh`): runs gitleaks on the staged
  changes and a private-terms check that refuses a commit adding a line with any term from ct-pass-store's local
  `.private-terms` (or `CT_PRIVATE_TERMS`), plus, automatically, the instance host from `phpunit.xml` and the fixture
  usernames. It never prints the term, only file, line and entry number. A fixture username that is a generic word
  of the project (the admin test user is literally named `churchtools`) is skipped from the automatic list, so the
  hook doesn't block every commit that mentions ChurchTools; the check says how many terms it skipped and why. The
  hook fails (non-zero exit) on any hit, and also when its sources can't be read, unless `CT_PRIVATE_CHECK=skip` is
  set for that one commit. This is the protection that matters: CI's
  scan only sees what was already pushed.
- **Checking the workflows before a push:** nothing is pushed without the owner, so the builder runs every workflow
  step locally (or with `act` if available) and hands over saying they have not yet run on GitHub.
- **The fakes use TLS:** ct-radius only accepts `https://` for ChurchTools and the backend, so the fakes serve HTTPS
  with a throwaway certificate authority made per run and trusted only by the test process (`NODE_EXTRA_CA_CERTS`);
  no product change.

## Review focus

The cases most likely to bite and least likely to be tested by accident:

1. A contract run with a prerequisite missing must abort, not pass.
2. Layer 3 must fail if it accidentally ran with `fake-ct-radius.sh` (it checks that ct-radius' own log lines exist).
3. The redaction must cover the token in error messages from the ChurchTools library (axios errors carry headers).
4. Cleanup must run after a failing case and after a crash of the previous run.
5. The fake's paging must use the same page size and `meta.pagination` shape as ChurchTools, or paging bugs hide.

## Left to the builder

File and helper names inside `tests/`; how the fakes' state is seeded; the exact sentinel values; how the EAP script
starts the fakes (a small Node launcher is fine); the order of the tasks.

## Later (not in this design)

The Docker image build in CI; a long-running ct-radius service; the shared-package cleanup of `ct-utils`;
Playwright once the extension has a demo mode.
