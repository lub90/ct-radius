# TODO

Open work on `feature/backend-cleanup`. Work stays on this branch; `main` is merged much later, once everything here
works. Last updated 2026-11-27.

## Security

- [ ] **Token leak, full sweep on this branch.** The known leaks are fixed (`loggableError` in `SnapshotCache` and the
  ct-utils `ExtensionData`/`Permissions`). Still to do: check every other path where a ChurchTools token, a backend
  token, a password or a private key could reach a log, an exception message, a RADIUS reply or the extension UI, fix
  what is found, and add guard tests. Note: `main` and `develop` still have the raw `console.error(…, error)` in
  `ExtensionData.ts`; they get the fix with the later merge.
- [ ] **Server on ct-utils v0.1.0.** `typescript/src/ct-utils/` is an old `git subtree` copy of
  `github.com/lub90/ct-utils` (2026-01, `c7c7f56`) with a local patch for the leak. Upstream ct-utils v0.1.0 no longer
  has `ExtensionData.ts`/`Permissions.ts`; it turns axios errors into its own error types (no request headers, so no
  token), handles 429 with a retry time and checks IDs before requests. The ct-radius extension and ct-pass-store
  already use it as `github:lub90/ct-utils#v0.1.0`. Move the server to it and drop the subtree copy.

## CI on GitHub

- [ ] **All three workflows are red** (run of 2026-11-21 on `f03dc3d`):
  - `ct-radius` and `extension`: `npm ci` fails. Not reproducible locally (fresh checkout, empty npm cache, Node 24).
    Needs the CI log. Suspect: ct-utils v0.1.0 needed "the optional @emnapi entries newer npm requires for npm ci" in
    its lockfile; the runner's npm may be newer than the local npm 11.6.2.
  - `secrets`: gitleaks 8.30.1 reports findings. Locally (gitleaks 8.21, which can't read `[[allowlists]]`) all 12
    findings are invented test material (test PEMs, the `Blubb…` test password in old `.env`/test files). Needs the CI
    log, or a local run of the pinned 8.30.1.
- [ ] Confirm the pinned gitleaks 8.30.1 honours the allowlists in `.gitleaks.toml`.

## Real-world checks

- [ ] **Build the Docker images** (`docker/ct-radius-base`, `docker/ct-radius-server`), also for arm64 (Raspberry Pi),
  and start `setup/docker-compose.yml` including the refresh job. Nothing on this branch has been built as an image yet.
- [ ] Walk through `docs/setup.md` (fresh install and upgrade) against the built image.
- [ ] Real phones and access points: logins with and without FreeRADIUS' answer cache, VLAN assignment, guests.
- [ ] Measure a login on a cache miss (target well under ~2 s) and a full refresh against the real instance.
- [ ] One run against the deployed ct-pass-store backend (so far only its local sandbox).
- [ ] The service user right "view" on the ct-radius extension: add it to `docs/setup.md` as a requirement.

## Review

- [ ] **Architecture, documentation and specs review** of the whole branch: does the architecture still fit after
  backend cleanup, fewer ChurchTools calls, guest fixes, test layers, frontend rework and contract credentials; are
  `README.md`, `docs/*.md` and the extension docs correct and complete; are the specs under `docs/superpowers/specs/`
  up to date with what was built, or marked as superseded.

## Tests and tooling (smaller)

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
- [ ] `typescript/package.json`: the `tar` override is temporary; drop it when `@keyv/sqlite` 6 is adopted.
- [ ] 6 low npm advisories in `typescript/`, moderate glob/minimatch in `extension/` (via `@vue/test-utils`).

## Housekeeping

- [ ] Two old stashes (January 2026) on `feature/convertToTypescript`: look at them, then drop or keep.
- [ ] Branches `feature/ct-guests`, `feature/vpn`, `feature/convertToTypescript`: still needed?
- [ ] Pushed history still holds an absolute home path (commits `879d804`, `b75565f`); rewriting it is the owner's call.
- [ ] Later: merge into `main`.
