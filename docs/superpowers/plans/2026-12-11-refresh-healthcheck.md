# Refresh Healthcheck Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `ct-radius-refresh` turns `unhealthy` in Docker when a module's snapshot is missing, made for another config, or older than 45 minutes.

**Architecture:** `SnapshotCache` reports the state of its stored snapshot without loading anything; the modules pass it on, `CtAuthProvider` collects it, and a new `health` command (next to `refresh`) turns it into one line per module and an exit code. `setup/docker-compose.yml` runs that command as the healthcheck of `ct-radius-refresh`; `docker/compose-login-test.sh` checks healthy → unhealthy → healthy in the real container.

**Tech Stack:** TypeScript (Node 24, ESM), commander, pino, keyv/SQLite, vitest; bash, Docker Compose.

**Spec:** `docs/superpowers/specs/2026-12-11-refresh-healthcheck-design.md`

## Global Constraints

- Limit: 45 minutes by default (`--max-age-minutes`, a positive number, fractions allowed).
- Compose healthcheck of `ct-radius-refresh` only: `interval: 5m`, `start_period: 5m`, `retries: 1`, `timeout: 30s`. No healthcheck on `ct-radius-server`.
- `health` never calls ChurchTools or the backend, never refreshes, never takes the refresh lock, prints no secret.
- Everything written into the repo is English (code, comments, docs, commit messages).
- Branch `feature/backend-cleanup`: commit and push allowed, never merge, never force-push.
- Notifications and automatic restart are out of scope (issue #4).

## Review Focus

1. A module without a snapshot method (a future module) → `health` skips it, exit code depends only on the others.
2. A config with only `ct-groups` (no guests) → only that module is checked.
3. The health command run as root in the container (manual `docker compose exec` without `-u`) must not create a root-owned cache file that locks out uid 65998 → `SnapshotCache`'s existing `restrictCacheFile` hands it to the directory owner; the guard test checks the healthcheck runs as the service's user (compose `user:` applies to healthchecks).
4. A snapshot with a `createdAt` in the future (clock change) → counts as fresh, not as an error.
5. `--max-age-minutes` given as `0`, `-1`, `abc` → exit 2 with a message, not "healthy".

---

### Task 1: The `health` command

**Files:**
- Modify: `typescript/src/core/cache/SnapshotCache.ts` (new method `status`)
- Modify: `typescript/src/core/AuthModule.ts` (optional `snapshotStatus`)
- Modify: `typescript/src/core/modules/ct-groups/CtGroupsModule.ts`, `typescript/src/core/modules/ct-guests/CtGuestsModule.ts`
- Modify: `typescript/src/core/CtAuthProvider.ts` (`snapshotStatuses`)
- Create: `typescript/src/health.ts`
- Modify: `typescript/src/index.ts` (dispatch `health` next to `keygen`, before `installLockReleaseOnSignals`)
- Test: `typescript/tests/core/cache/SnapshotCache.test.ts` (or the existing SnapshotCache test file), `typescript/tests/health.test.ts`, `typescript/tests/core/CtAuthProvider*.test.ts` (whichever file tests `refreshAll`)

**Interfaces:**
- Produces:
  - `export type SnapshotStatus = { state: "missing" } | { state: "otherConfig"; ageMs: number } | { state: "present"; ageMs: number }` in `SnapshotCache.ts`
  - `SnapshotCache.status(): Promise<SnapshotStatus>` — reads the stored snapshot only; `ageMs = max(0, now - createdAt)`; `otherConfig` when `isCurrent` is set and false.
  - `AuthModule.snapshotStatus?(): Promise<SnapshotStatus>`
  - `CtAuthProvider.snapshotStatuses(): Promise<{ module: string; status: SnapshotStatus }[]>` — modules without `snapshotStatus` are left out.
  - `export const DEFAULT_MAX_AGE_MINUTES = 45` and `runHealth(argv: string[]): Promise<number>` in `src/health.ts`; options `--config <path>` (required), `--env <path>`, `--max-age-minutes <n>`.
  - Output, one line per module on stdout, exactly:
    - `ct-groups: ok, snapshot 12 minutes old`
    - `ct-groups: snapshot 50 minutes old, limit 45 minutes`
    - `ct-groups: no snapshot yet`
    - `ct-groups: snapshot made for another config (e.g. changed groups)`
  - Exit codes: 0 all ok; 1 any module not ok, or no module with a snapshot, or the provider can't be built (message on stderr); 2 invalid arguments.
  - The provider's logger in `health` writes to stderr (fd 2), level `warn`.

- [ ] **Step 1: Failing tests for `SnapshotCache.status`**

```ts
it("status: missing without a snapshot, and never loads", async () => {
  const load = vi.fn();
  const cache = makeCache({ load, now: () => 1_000_000 });
  expect(await cache.status()).toEqual({ state: "missing" });
  expect(load).not.toHaveBeenCalled();
});
it("status: present with its age after a refresh", /* refresh at t, status at t+90_000 → { state: "present", ageMs: 90_000 } */);
it("status: otherConfig when isCurrent is false", /* isCurrent: () => false → { state: "otherConfig", ageMs } */);
it("status: a createdAt in the future counts as age 0", /* now moves back 60_000 → ageMs 0 */);
```

- [ ] **Step 2: Run them, expect FAIL** (`npx vitest run <SnapshotCache test file>`: `status is not a function`).

- [ ] **Step 3: Implement `status()`**, `snapshotStatus()` in both modules (`(await this.getDirectory()).status()`), `CtAuthProvider.snapshotStatuses()`. Test for the provider: modules without the method are skipped; with two modules both are listed in config order.

- [ ] **Step 4: Failing tests for `runHealth`** in `tests/health.test.ts`, with `CtAuthProvider` mocked as in `tests/refresh.test.ts` (capture stdout):
  - all `present` under 45 min → 0, lines `… ok, snapshot N minutes old`; `CtAuthProvider` called with `("c.json", "e.env", <logger>)` and nothing calls `refreshAll`.
  - one `present` at 46 min → 1, line `snapshot 46 minutes old, limit 45 minutes`.
  - `--max-age-minutes 0.5` with 40 s → 1; with 20 s → 0.
  - `missing` → 1 `no snapshot yet`; `otherConfig` → 1.
  - empty list → 1 (message on stderr: no module with a snapshot).
  - provider constructor throws → 1, message on stderr, nothing on stdout.
  - `--max-age-minutes` `0`, `-1`, `abc` → 2; missing `--config` → non-zero.
  - Ages are floored to whole minutes in the output; the comparison uses milliseconds.
- One unreal-provider test: real `CtAuthProvider` with a temp config (ct-groups + ct-guests, cache files in a temp dir, env file with dummy values, `CT_SERVER_URL` `https://127.0.0.1:9`), snapshots written via `SnapshotCache.refresh()` with a stub load beforehand: `runHealth` → 0 and `globalThis.fetch` spy not called; with a config of only `ct-groups` exactly one line is printed. If building the real modules needs key files, reuse the helpers the existing module tests use.

- [ ] **Step 5: Run, expect FAIL; implement `src/health.ts` and the `index.ts` dispatch; run until PASS.** Then `npx tsc --noEmit` and the whole suite `npm test -- --run`: all pass (the leak-sweep guards scan new sources too).

- [ ] **Step 6: Commit** `Health command: reports each module's snapshot (missing, other config, age) without calling ChurchTools`.

### Task 2: Compose healthcheck, guard and docs

**Files:**
- Modify: `setup/docker-compose.yml`
- Create: `typescript/tests/guards/healthcheck.test.ts`
- Modify: `docs/setup.md`, `docs/security/leak-sweep.md`, `TODO.md`

**Interfaces:**
- Consumes: the `health` command and its options from Task 1.

- [ ] **Step 1: Failing guard test** (regex over `setup/docker-compose.yml`, as `refreshNow.test.ts` does; no YAML library):
  - the `ct-radius-refresh` block has a `healthcheck` whose `test` is `["CMD", "node", "/ct-radius/dist/index.js", "health", "--config", <config path of the loop's refresh command>, "--env", <env path of the loop's refresh command>]` (paths taken from the loop command, so they can't drift apart);
  - `interval: 5m`, `timeout: 30s`, `start_period: 5m`, `retries: 1`;
  - the `ct-radius-refresh` block keeps `user: "65998:65998"` (the healthcheck runs as that user);
  - the `ct-radius-server` block has no `healthcheck`.
- [ ] **Step 2: Run, FAIL; add the block to `setup/docker-compose.yml`** with a comment: what unhealthy means (a module's list missing, made for another config, or older than 45 minutes: two refreshes in a row failed), and that Docker only reports it. **Run, PASS.**
- [ ] **Step 3: Docs.**
  - `docs/setup.md`: new section `### Is the refresh working? (healthcheck)` after "Load ChurchTools changes at once": `sudo docker compose ps` shows `healthy`/`unhealthy`/`starting` for `ct-radius-refresh`; the first check is 5 minutes after a start; `unhealthy` means; what to do (`sudo docker compose logs ct-radius-refresh` for the `Refresh of module … failed: …` line, fix the cause, `sudo ./refresh-now.sh`; the status turns healthy at the next check); how to run the check by hand: `sudo docker compose exec -u 65998:65998 ct-radius-refresh node /ct-radius/dist/index.js health --config /ct-radius/config.json --env /ct-radius/.env`; monitoring tools can read Docker's health status; notifications are issue #4.
  - Upgrade: a new subsection `### Upgrading to the healthcheck` under "Upgrading from an earlier version": copy the `healthcheck` block into the existing `docker-compose.yml` (or copy the new file and carry over own changes), rebuild the image, `sudo docker compose up -d`.
  - `docs/security/leak-sweep.md`: a row for the `health` output (module names, ages, states; no value from `.env` or the snapshots) and its guard (`tests/health.test.ts`).
  - `TODO.md`: an entry for the healthcheck (done, spec link, issue #4 for notifications).
- [ ] **Step 4: Run** `npm test -- --run` (all pass) **and commit** `Compose healthcheck of ct-radius-refresh (health command, every 5 min, 5 min start period); docs`.

### Task 3: The container test checks the healthcheck

**Files:**
- Modify: `docker/compose-login-test.sh`, `docs/testing.md`

**Interfaces:**
- Consumes: the compose healthcheck (Task 2), the fakes' control endpoint `POST /down {"service":"ct","down":bool}`.

- [ ] **Step 1: Override.** In the test-only `docker-compose.override.yml`, `ct-radius-refresh` gets a `healthcheck` with the same `test` plus `"--max-age-minutes", "0.5"`, `interval: 3s`, `start_period: 0s`, `retries: 1`. The script checks (like it does for `inner-tunnel.test`) that the override's `test` equals the shipped one plus exactly these two arguments.
- [ ] **Step 2: New checks after check 5**, each with its own `OK` line, waiting with bounded loops (`docker inspect -f '{{.State.Health.Status}}' "$REFRESH_CONTAINER"`, up to 120 s):
  - 6 the refresh service turns `healthy`;
  - 7 ChurchTools down (fakes control): it turns `unhealthy` once the snapshot is older than 30 s, and a manual refresh fails (sudo mode: `sudo ./refresh-now.sh` in the folder; container mode: the same `exec -T ct-radius-refresh node … refresh …` through `compose`), status stays `unhealthy`;
  - 8 ChurchTools up, the manual refresh succeeds (exit 0) and the service turns `healthy` again.
  - The secret guard (now check 9) runs last and also searches the healthcheck output (`docker inspect -f '{{json .State.Health.Log}}'`). Final line `All 9 container checks passed.`
- [ ] **Step 3: Run** `sg docker -c 'docker/compose-login-test.sh'` locally: all 9 pass; break it once on purpose (healthcheck `retries`/`test` removed from the shipped compose file, or `health` always exit 0) and see check 6 or 7 fail; revert.
- [ ] **Step 4: Docs.** `docs/testing.md`: the compose-setup row and section mention the healthcheck checks.
- [ ] **Step 5: Full verification and commit:** `npx tsc --noEmit`, `npm test -- --run`, `bash freeradius-configs/tests/run-eap-tests.sh`, `--real`, the container test; commit `Container test: healthcheck turns unhealthy when the lists age and healthy after refresh-now`; push; watch CI (Secrets, ct-radius, Docker incl. `compose-login`) until green.
