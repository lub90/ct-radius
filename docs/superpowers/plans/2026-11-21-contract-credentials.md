# Contract credentials file Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Both contract runs (`typescript/` and `extension/`) read one gitignored `contract.local.json` at the
repository root and authenticate with ChurchTools login tokens only. They no longer use ct-pass-store's
`phpunit.xml`, its fixtures or any password.

**Architecture:**
- A dependency-free Node module, `scripts/contract-config.mjs` (with hand-written types in `contract-config.d.mts`),
  reads and validates the file. Both runs import it by relative path.
- The two `contract.sh` scripts only pass the file's path (`CT_CONTRACT_CONFIG`). No token passes through the shell.
- The commit guard `scripts/check-private.mjs` takes its host and person terms from the same file.

**Tech Stack:** Node ≥ 22 ESM, `node --test` (scripts), Vitest (typescript/, extension/), bash.

**Spec:** `docs/superpowers/specs/2026-11-21-contract-credentials-design.md`

## Global Constraints

- **The file:**
  - `contract.local.json` sits at the repository root and is gitignored (`/contract.local.json`).
  - The committed template is `contract.local.example.json`.
  - Its path can be overridden with `CT_CONTRACT_CONFIG`. Relative paths are resolved against the repository root.
- **File shape** (exact keys):
  - `apiUrl`, `serviceToken`;
  - `operator: { id, token, username? }`;
  - `admin?: { id, token, username? }`, which falls back to `operator` when absent;
  - `normals: [{ id, username }, …]` with at least 1 entry;
  - `persons: { active, archived, deleted }`.
  - Unknown extra keys inside person objects are allowed and ignored by the reader. The commit guard reads them, for
    example `firstName`, `lastName` and `email`.
- **The host:**
  - It is accepted only if it is `https:`, its path is `/api`, it has exactly three labels and ends in
    `.church.tools`, and its first label matches `^jeremia(-[a-z0-9-]+)?$`, compared case-insensitively.
  - Anything else is rejected before any request.
- **The file mode:** if any group or other bit is set (`(mode & 0o077) !== 0`), the reader rejects the file with a
  problem that names `chmod 600 <path>`.
- **Errors:**
  - Every validation error names fields and the path, never a value.
  - A JSON parse error's own message is never shown, because it can quote content.
- **Auth:**
  - Every token is sent as `Authorization: Login <token>`.
  - `POST /login` and every password are removed from both runs.
- **No real values in committed code or tests:**
  - Use invented IDs, tokens and usernames.
  - Build a test host by joining strings, e.g. `['jeremia-test', 'church', 'tools'].join('.')`. The commit guard's
    built-in pattern flags any literal `<label>.church.tools` other than xyz, example, www, forum and your.
- **No live calls during implementation:**
  - No task runs `npm run test:contract`.
  - The controller runs it only after the owner has created the file and asks for it.
- **ct-pass-store is read-only:**
  - The server run still uses its pinned backend commit and `.private-terms`.
  - Nothing is written there.
- **Commit trailer:** `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **A file saved with a BOM or CRLF line endings** (Windows editor): it should load as normal. The reader strips a
   leading `﻿`. Test in Task 1.
2. **`apiUrl` with a trailing slash, or without `/api`:** a trailing slash is trimmed; a missing `/api` is rejected
   with a clear problem. Tests in Task 1.
3. **A token pasted with surrounding whitespace or a newline:** it is trimmed. A token that is empty after trimming
   is rejected. Test in Task 1.
4. **A host that only looks like jeremia** (written here as label sequences; `ct` stands for the ChurchTools cloud
   domain): `JEREMIA-x` + ct is accepted (the check ignores case); `jeremia` + `evil` + ct, `jeremiah` + ct and
   `jeremia-x` + ct + `evil` are rejected. Tests in Task 1.
5. **A token or username leaking into output** (a config error, the redaction of either run): the tokens and every
   username from the file are redacted. Tests in Task 1 (error text) and Task 3 (`secretsOf`).

---

### Task 1: Shared reader, template, gitignore

**Files:**
- Create: `scripts/contract-config.mjs`, `scripts/contract-config.d.mts`, `scripts/contract-config.test.mjs`,
  `contract.local.example.json`
- Modify: `.gitignore` (add `/contract.local.json`), `.github/workflows/secrets.yml:58` (also run
  `node --test scripts/contract-config.test.mjs`)

**Interfaces:**
- Produces:
  ```ts
  export interface TokenPerson { id: number; token: string; username?: string }
  export interface Person { id: number; username: string }
  export interface ContractConfig {
    apiUrl: string;   // https://<host>/api, no trailing slash
    root: string;     // https://<host>
    host: string;     // lowercase hostname
    serviceToken: string;
    operator: TokenPerson;
    admin: TokenPerson; // === operator's values when absent in the file
    normals: Person[];  // length >= 1
    persons: { active: number; archived: number; deleted: number };
  }
  export class ContractConfigError extends Error { readonly problems: string[] } // message: "contract.local.json: " + problems.join("; ")
  export function isJeremiaHost(hostname: string): boolean;
  export function defaultConfigPath(): string;               // <repo root>/contract.local.json (from import.meta.dirname)
  export function loadContractConfig(file?: string): ContractConfig; // file defaults to defaultConfigPath()
  ```
- IDs are positive safe integers, never numeric strings.
- Strings (tokens, usernames, apiUrl) are trimmed before they are checked.

- [ ] **Step 1: Write failing tests** in `scripts/contract-config.test.mjs` (`node:test`, temp directory per test,
  file written with mode `0o600` unless the case says otherwise):
  - `loads a valid file`: the result `deepEqual`s the expected config; `admin` equals `operator`; a trailing `/` in
    `apiUrl` is trimmed; `root` and `host` are derived from it.
  - `uses admin when given`.
  - `strips a BOM and accepts CRLF`.
  - `trims tokens; rejects a token that is empty after trimming`: the problems include `operator.token`.
  - `rejects a missing file`: the message names the path and `contract.local.example.json`.
  - `rejects mode 644`: the problems include `chmod 600 <path>`.
  - `hides the JSON parse message`: the content is `{"serviceToken": "zzsecretzz",` (invalid JSON); the message does
    not contain `zzsecretzz`.
  - `lists every problem at once`: id `"12"`, id `0`, empty `normals`, missing `persons.deleted`. The error's
    `problems.length` is ≥ 4 and the message contains none of the token values.
  - `isJeremiaHost`:
    - true for `jeremia`, `jeremia-x` and `JEREMIA-x` (each followed by `.church.tools`);
    - false for `jeremiah`, `jeremia` + `evil` (both followed by the cloud domain), `jeremia-x` + the cloud domain +
      `evil`, and `other` + the cloud domain;
    - build every host by joining strings.
  - `rejects http, a path other than /api, and a non-jeremia host`: each case gives one `apiUrl` problem.
- [ ] **Step 2:** `node --test scripts/contract-config.test.mjs` → FAIL (module missing).
- [ ] **Step 3: Implement** `scripts/contract-config.mjs` and `.d.mts` per the Interfaces block.
  - Collect all problems first, then throw one `ContractConfigError`.
  - Read with `fs.readFileSync`; check `fs.statSync(file).mode`.
- [ ] **Step 4:** `node --test scripts/contract-config.test.mjs` → PASS.
- [ ] **Step 5: Write `contract.local.example.json`:**
  - `apiUrl`: `https://your.church.tools/api` (a placeholder; the reader rejects it on purpose).
  - Tokens: `"<login token>"`.
  - `operator`, `admin` and two `normals` with invented IDs and usernames such as `"<username>"`.
- [ ] **Step 6: Add the gitignore line and the CI step.**
  - Check: `git check-ignore contract.local.json` prints the name.
  - Check: `node scripts/check-private.mjs --staged` exits 0.
- [ ] **Step 7: Commit** `Contract runs: shared reader for contract.local.json`.

### Task 2: Commit guard reads contract.local.json

**Files:**
- Modify: `scripts/check-private.mjs`: header comment lines 8-12, `readPhpunit`, `readFixtures`, `loadEntries`
  (lines 163-200)
- Modify: `scripts/check-private.test.mjs`: `makeStore` and the cases that use `phpunit` or `fixtures`

**Interfaces:**
- Consumes: nothing from Task 1 at run time. The guard parses the JSON itself (it must run without
  `contract.local.json` being valid, and must not apply the mode check).
- Produces: the sources become `block list (.private-terms)` (unchanged) and `contract.local.json`. The second
  source's path is `env.CT_CONTRACT_CONFIG` (relative paths resolved against the repo root), else
  `<root>/contract.local.json`.
  - From it come: the hostname of `apiUrl` (source label `contract host`), and every string under a key `username`,
    `firstName`, `lastName` or `email` anywhere in the file (source label `contract person`).
  - It keeps today's `MIN_FIXTURE_LENGTH` and `GENERIC_WORDS` skip and its note.
  - `phpunit.xml`, `CT_FIXTURES_DIR` and `readPhpunit` are removed. `CT_PASS_STORE_DIR` remains only for
    `.private-terms`.
  - A missing or unparsable file is "unreadable", with the same exit behaviour as today, and no message is shown.

- [ ] **Step 1: Rewrite the affected tests.**
  - `makeStore` gets `{ terms, contract }`, where `contract` is an object written as the file and passed via
    `CT_CONTRACT_CONFIG`.
  - `contract host becomes a term`: `apiUrl` `https://inventedhost.example.test/api` → a hit reported as
    `matches contract host entry #1`.
  - `contract persons become terms`: `normals[0].username` `quillmeyer` and `operator.firstName` `Zebrafant` → both
    hit; `admin` and `test` are skipped as generic.
  - `missing contract file is unreadable in --staged`: exit 2, and `CT_PRIVATE_CHECK=skip` gives a warning.
- [ ] **Step 2:** `node --test scripts/check-private.test.mjs` → FAIL.
- [ ] **Step 3: Implement** the new source per the Interfaces block.
- [ ] **Step 4:** `node --test scripts/check-private.test.mjs` → PASS.
- [ ] **Step 5: Commit** `check-private: host and person terms from contract.local.json`.
  - Committing now needs the file or `CT_PRIVATE_CHECK=skip`. Use `CT_PRIVATE_CHECK=skip git commit …` if the file
    does not exist yet, and say so in the report.

### Task 3: Server run uses the file and tokens

**Files:**
- Modify: `typescript/scripts/contract.sh`:
  - header comment step 2;
  - drop `read_env`, `phpunit`, `CT_API_URL`, `CT_API_TOKEN`;
  - `export CT_CONTRACT_CONFIG` = the absolute form of `${CT_CONTRACT_CONFIG:-$repo_dir/contract.local.json}`;
  - keep `unset CT_API_URL CT_API_TOKEN` and the sandbox export.
- Modify: `typescript/tests/contract/live/setup.ts`: `FixtureUser`, `ContractEnv`, `SetupDeps`,
  `missingPrerequisites`, `loadContractEnv`, `secretsOf`, and the doc comments that name phpunit.xml or fixtures.
- Modify: `typescript/tests/contract/live/instance.ts:284-343` (`CtSession`).
- Modify: `typescript/tests/contract/live/ct.live.test.ts:28-35`.
- Modify: `typescript/tests/contract/live/setup.unit.test.ts`, and any unit test that constructs `CtSession`.

**Interfaces:**
- Consumes: `loadContractConfig`, `ContractConfigError`, `ContractConfig`, `TokenPerson`, `Person` from
  `../../../../scripts/contract-config.mjs` (Task 1).
- Produces:
  - `SetupDeps` loses `fixturesDir` and gains `loadConfig: (file: string) => ContractConfig`, which defaults to
    `loadContractConfig`.
  - `ContractEnv`:
    - `admin: TokenPerson`;
    - `normal: Person`;
    - `second: { id: number; username?: string }`, i.e. `normals[1] ?? admin`;
    - `apiToken` = `config.serviceToken`;
    - `apiUrl`, `root`, `host` and `persons` come from the config;
    - the other fields are unchanged.
  - `missingPrerequisites`:
    - if `env.CT_CONTRACT_CONFIG` is missing, it reports
      `environment variable CT_CONTRACT_CONFIG (npm run test:contract sets it)`;
    - otherwise each `ContractConfigError.problems` entry becomes one missing item;
    - the tool, lock and sandbox checks are unchanged.
  - `secretsOf(env)` = `[serviceToken, admin.token, host, apiUrl, root, normal.username, admin.username?,
    second.username?]` without undefined or empty values.
  - `new CtSession(root: string, token: string, realFetch = globalThis.fetch)`:
    - every request sends `Authorization: Login <token>`;
    - the cookie jar and the CSRF token for writes stay as they are (spec, my call);
    - `login()` is removed;
    - adds `async whoamiId(): Promise<number>`, which runs `GET /whoami` and throws unless `data.id` is a positive
      safe integer.
  - In `ct.live.test.ts`:
    - `const admin = new CtSession(env.root, env.admin.token)`;
    - `if (await admin.whoamiId() !== env.admin.id) throw new Error("contract: the admin token is not person " + env.admin.id)`
      before `prepareInstance`.

- [ ] **Step 1: Update `setup.unit.test.ts`.**
  - `completeDeps()` gets `loadConfig: () => CONFIG`, an invented config with host `ct.example` (`loadConfig` is
    injected, so the jeremia check is not part of this unit).
  - Replace the fixture-file cases with these:
    - `reports a missing CT_CONTRACT_CONFIG`;
    - `turns config problems into missing items`: `loadConfig` throws `new ContractConfigError(["operator.token is empty"])`
      → `missing` contains `operator.token is empty`;
    - `second falls back to admin`;
    - `secretsOf holds both tokens and every username, nothing undefined`.
  - Add `CtSession sends the login token and no /login`: a fake fetch records the requests;
    `request("GET", "/whoami")` carries `Authorization: Login t0k`, and no request path is `/login`.
- [ ] **Step 2:** `cd typescript && npx vitest run tests/contract/live` → the new cases FAIL.
- [ ] **Step 3: Implement** per the Interfaces block. Fix the doc comments in `setup.ts` and `ct.live.test.ts` so
  they name `contract.local.json`.
- [ ] **Step 4:** `cd typescript && npx vitest run && npm run build -- --noEmit` → PASS.
  - Also: `grep -rn "phpunit\|admin_users\|fixtures\|pwd" typescript/scripts typescript/tests/contract/live` shows no
    use left (the `.lock` and `.cache` paths stay).
- [ ] **Step 5: Commit** `Server contract run: contract.local.json and login tokens`.

### Task 4: Extension run uses the file and the operator token

**Files:**
- Modify: `extension/scripts/contract.sh`:
  - header comment;
  - drop the php check, `read_env`, `phpunit`, the `CT_PASS_STORE_DIR` export;
  - `unset CT_API_URL CT_API_TOKEN CT_FIXTURES_DIR CT_PASS_STORE_DIR`;
  - export `CT_CONTRACT_CONFIG` as in Task 3.
- Modify: `extension/tests/contract/setup.contract.test.ts`:
  - the header comment (lines 16-30);
  - `RAW_URL` / `instanceRoot` (35-49);
  - `adminFixture`, `CookieJar`, `login`, `sessionClient` (299-410);
  - `beforeAll` (450-463);
  - the cleanup label at line 503;
  - the R5 report text at line 652.

**Interfaces:**
- Consumes: `loadContractConfig`, `ContractConfig` from `../../../scripts/contract-config.mjs` (Task 1).
- Produces (inside the test file only):
  - `const CONFIG = loadContractConfig(process.env.CT_CONTRACT_CONFIG)` at import;
  - `RAW_URL = CONFIG.apiUrl`;
  - `instanceRoot()` stays as a second, local guard;
  - `addSecrets(CONFIG.operator.token, CONFIG.operator.username ?? '')`;
  - `client = createClient({ baseUrl: ROOT.origin, loginToken: CONFIG.operator.token, timeoutMs: 30_000 })`;
  - `operatorId !== CONFIG.operator.id` throws `contract: the operator token is not person <id>`;
  - texts say "operator" where they said "admin fixture";
  - all other behaviour (snapshot, rights, cleanup) is unchanged.

- [ ] **Step 1: Make the changes** per the Interfaces block. This file is the contract run itself and has no unit
  test. Its check is the type check plus the absence of the old paths.
- [ ] **Step 2:** `cd extension && npm run typecheck && npm test` → PASS.
  - Also: `grep -n "login\|pwd\|cookie\|CookieJar\|admin_users\|phpunit\|CT_PASS_STORE_DIR" extension/scripts/contract.sh extension/tests/contract/setup.contract.test.ts`
    shows nothing but the `Login <redacted>` redaction regex.
- [ ] **Step 3: Commit** `Extension contract run: contract.local.json and the operator's login token`.

### Task 5: Docs

**Files:**
- Modify: `docs/testing.md`, the sections about the contract runs:
  - where credentials come from (`contract.local.json`, template, `chmod 600`, `CT_CONTRACT_CONFIG`);
  - what each token needs (service user as today; operator: an admin with "administer persons"; admin and operator
    may be the same person);
  - that the commit guard reads person names from the file, so the owner should keep each person's username there
    (and optionally `firstName`, `lastName`, `email`);
  - what still comes from ct-pass-store (pinned backend commit, `backendUrl` setting, `.private-terms`).
- Modify: `extension/README.md`, `extension/CHANGELOG.md`:
  - the contract run passed against the test instance on 2026-11-21 (6/6), replacing "not run live yet";
  - the run now needs `contract.local.json`.
- Modify: `typescript/README.md`, only if it names phpunit.xml or the fixtures (check with grep).

- [ ] **Step 1: Edit the docs.**
  - Check: `grep -rn "phpunit.xml\|admin_users\|CT_FIXTURES_DIR\|not run live" docs/testing.md extension typescript/README.md --include=*.md`
    shows no outdated statement.
- [ ] **Step 2: Commit** `Docs: contract runs read contract.local.json`.

## After the plan (controller, not a task)

- Update the memory `testing-against-churchtools.md`: credentials now come from `contract.local.json`.
- The owner creates `contract.local.json` from the template with `chmod 600`, using their own tokens. The controller
  never writes or reads token values.
- Then, on the owner's request, the controller runs both contract runs against jeremia.
