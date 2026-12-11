# Issues #5 and #6: least secrets for the refresh service, strict cache path, current contract run, code hygiene

Approved by the owner on 2026-12-11 (#5 as proposed in the conversation; #6 "erledigen" without further input). The
owner is away; the implementer decides open details and records them as rulings.

## Intent

ct-radius goes into production at the owner's congregation soon. Before that:

- the refresh container, which talks to ChurchTools every 15 minutes, should hold only what it needs (ChurchTools URL and
  token), so a compromise of it exposes no key and no passphrase (#5);
- an upgraded installation with an old `config.json` must not look healthy while logins use private snapshots (#5);
- the contract run must test the current ct-pass-store backend, not one 282 commits old (#6);
- small code findings: a base64 check that does nothing, an unused required `apiToken`, no ESLint, `any` types (#6).

## #5 Least secrets for `ct-radius-refresh`

**Compose (`setup/docker-compose.yml`):** the `ct-radius-refresh` service has no `env_file`, no `.env` mount and no
`machine-client.pem` mount. It gets

```yaml
environment:
  CT_SERVER_URL: ${CT_SERVER_URL}
  CT_API_TOKEN: ${CT_API_TOKEN}
```

Compose reads both from the `.env` next to the file (its interpolation file). The refresh loop, the healthcheck and
`setup/refresh-now.sh` call `refresh`/`health` without `--env`. `ct-radius-server` is unchanged.

Rejected: a second secrets file for the refresh service (secrets maintained twice); keeping `.env` but reading fewer
variables (no smaller blast radius).

**Code:**
- ct-groups' schema: `privateDecryptionKeyPassword` and `machineClientKeyPassword` become optional; `apiToken` is
  removed from the schema and from the env merge. A config that sets `apiToken` (or either password) in the JSON is
  still refused, as today.
- `CtGroupsModule.getPasswordService` (only member logins reach it) checks that both passphrases are set and throws
  `ct-groups: CT_GROUPS_PRIVATE_DECRYPTION_KEY_PWD and CT_GROUPS_MACHINE_CLIENT_KEY_PWD must be set for member logins`
  (naming the missing ones). Effect: with a missing passphrase the server container rejects member logins only; guest
  logins keep working (before: every login failed at config load).
- `refresh` and `health` work with only `CT_SERVER_URL` and `CT_API_TOKEN` in the environment.

**Cache path:** in `refresh` and `health`, a module cache file outside `/ct-radius/cache/` is an error when the
directory `/ct-radius/cache` exists (inside the container); otherwise (local runs, tests) it stays a warning. The
message names the module, its path and the expected directory. `health` prints it as one line and exits 1.

**Tests:** unit tests for the schema (no passphrases needed to construct the module, refresh works), the lazy check
(member login without passphrase → error naming the variable; guest path unaffected), the cache path rule (error with
the directory present, warning without; injectable directory check). The container test checks that the refresh
container has neither passphrase in its environment (names only, values never printed) and no `machine-client.pem`.

**Docs:** `docs/setup.md` (upgrade checklist: copy the new `docker-compose.yml` and `refresh-now.sh` — an old
`refresh-now.sh` passes `--env` and fails; "What changed"), `setup/env.example` comment, `setup/config-reference.jsonc`,
`docs/security/leak-sweep.md`, TODO.md.

## #6 Contract run on the current backend

- Raise `typescript/tests/contract/ct-pass-store.lock` to the head of ct-pass-store's `feature/backend-cleanup`
  (the branch the pinned commit is on; the sandbox with `CPS_SANDBOX_MACHINE_CLIENTS` exists there). Never write into
  ct-pass-store; `git archive` reads it.
- Run `npm run test:contract` (allowed against the test instance only; it reads `contract.local.json` itself, which
  the implementer never opens). Fix what breaks on the ct-radius side. If the run cannot start (missing composer, file,
  rights), record why and leave the lock raised with the reason in TODO.md.
- Record the result in TODO.md and docs/testing.md.

## #6 Smaller findings

- `CtPasswordService.decryptPwd`: strict base64 check (standard alphabet, optional `=` padding, length a multiple of 4
  after trimming; whitespace inside is not allowed) with the existing message `Encrypted password is not valid base64`.
- `credentials.apiToken`: removed with #5.
- ESLint in `typescript/`: flat config with `@eslint/js` recommended and `typescript-eslint` recommended, `npm run lint`,
  a CI step in `ct-radius.yml`. `@typescript-eslint/no-explicit-any` is an error in `src/` and off in `tests/` (mocks
  and fixtures). The 16 `any` in `src/` become `unknown` with narrowing, zod types or ct-utils types. Lint findings in
  existing code are fixed, not suppressed, unless a fix would change behaviour (then a scoped disable with a reason).

## Non-goals

- No change to the login path's refresh (TODO "Drop the login-path refresh" stays a decision for the owner).
- No thread pool change, no notifications (#4).
- Nothing written into ct-pass-store; nothing run against the production instance.
