# Contract runs: own credentials file, tokens only (Design)

> Status: for approval, 2026-11-21. Branch `feature/backend-cleanup`.

## Intent

Today both contract runs take their credentials from another repository:

- the server run (`typescript/`) and the extension run (`extension/`) both read
  `ct-pass-store/backend/phpunit.xml` via `php -r`;
- both use the fixture users in `ct-pass-store/backend/tests/Contract/fixtures/*`;
- they log the admin fixture user in with a password.

The owner finds this fiddly ("Gefrickel"). The goal: ct-radius owns its own gitignored credentials file, and both runs
authenticate with ChurchTools login tokens only. No passwords are needed.

## Goals

- One file, `contract.local.json` at the repository root, is the only source of instance and person data for both runs.
- The file is gitignored, and a committed template sits next to it: `contract.local.example.json`.
- Authentication uses tokens only:
  - the service token stands in for ct-radius' own service user (server run);
  - the operator token belongs to an admin person who prepares the instance (server run) and holds the rights the
    extension run changes.
  - Each token is sent as `Authorization: Login <token>`. `POST /login` and every password are no longer used.
  - *My call (plan):* the server run's `CtSession` keeps its cookie jar and its CSRF token for writes. ct-utils also
    fetches one for writes under a login token, and dropping it is a risk to the run with no gain. The extension run
    uses ct-utils' `createClient({ loginToken })`, which handles both itself.
- Before the first write, a run checks the operator token with `GET /whoami`. If the returned person ID differs from
  the `operator.id` in the file, the run aborts. A mixed-up token therefore cannot change the wrong account.
- `scripts/check-private.mjs` also reads the host and every username from the new file, so the commit guard keeps
  its coverage.

## Non-goals

- The server run still needs ct-pass-store's backend code at the pinned commit (`ct-pass-store.lock`, sandbox export,
  composer) and the instance's `backendUrl` setting. Only the credentials move.
- `.private-terms` stays in ct-pass-store.
- No change to what the tests check.

## Anti-goals

- No token passes through a shell variable or `.env`.
- No token or username appears in output; the existing redaction also covers the values read from the file.
- Only the host given in the file is allowed, and that host must still pass the existing jeremia guard
  (`jeremia` or `jeremia-…` under `*.church.tools`). A file that points elsewhere aborts before the first request.

## Approaches

| | Approach | Trade-off |
|---|---|---|
| **A (chosen)** | JSON file, read and validated in Node by one small shared module | Structured person lists; tokens stay in process memory; needs one module shared by both packages |
| B | `.env` sourced by the shell scripts | Closest to today; person lists fit badly; tokens end up in every child process's environment |
| C | One file per run | Independent packages; URL and operator token are duplicated and can drift apart |

The owner picked A.

## File format (owner's decisions plus my calls)

```json
{
  "apiUrl": "https://<instance>.church.tools/api",
  "serviceToken": "…",
  "operator": { "id": 0, "token": "…" },
  "admin":    { "id": 0, "token": "…" },
  "normals":  [ { "id": 0, "username": "…" }, { "id": 0, "username": "…" } ],
  "persons":  { "active": 0, "archived": 0, "deleted": 0 }
}
```

- Owner's decision: the operator and the admin are separate fields, and they may be the same person. The owner will
  currently enter the admin fixture person's token in both.
  - *My call:* `admin` is optional and falls back to `operator`.
  - The server run uses `admin` for `prepareInstance`; the extension run uses `operator`.
- *My call:* `normals` keeps IDs and usernames only. The server run needs the usernames to mint JWTs and the IDs for
  group membership; it never needs their passwords. `second` is still `normals[1] ?? admin`.
- *My call:* the file must have mode `600`. A run aborts on looser permissions and names the `chmod` command that fixes it.

## Shape of the change

- **Shared reader** `scripts/contract-config.mjs`:
  - `loadContractConfig(path)` → a validated config or one error that lists every problem: missing file, wrong mode,
    host outside the guard, empty token, non-integer IDs.
  - `whoami(root, token)` → the person ID.
- **Server run:**
  - `contract.sh` drops `php -r` and `phpunit.xml` and passes only the file path to the tests (`CT_CONTRACT_CONFIG`).
  - `setup.ts` builds `ContractEnv` from the reader instead of from env vars and fixtures.
  - `CtSession` authenticates by token.
  - `secretsOf` adds both tokens and the usernames `/whoami` reports.
  - The service token still goes to the sandbox as today (`startSandbox({ apiToken })`): that is ct-pass-store's
    backend under test.
- **Extension run:**
  - `contract.sh` passes only the file path.
  - `setup.contract.test.ts` takes the URL and operator from the reader and checks the operator with `/whoami` before
    the rights snapshot.
  - It drops `adminFixture()` and `login()`.
- **Commit guard:** `check-private.mjs` reads `contract.local.json` (host plus usernames) in place of phpunit.xml and
  the fixtures.
  - *My call:* there is no fallback to the old sources. If the file is missing, the guard fails exactly as it does today
    when a private source is missing (`CT_PRIVATE_CHECK=skip` remains the escape hatch).
- **Docs and memory:** update `docs/testing.md`, both READMEs and `.gitignore`. Record the passed run of 2026-11-21.
  Update the memory note on testing credentials.

## Left to the builder

- Exact error texts and the module's internal structure.
- How the unit tests fake the file (temp directory, mode bits).
