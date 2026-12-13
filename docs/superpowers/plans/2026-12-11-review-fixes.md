# Review Fixes (architecture and documentation review, 2026-12-11) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix what the whole-branch architecture and documentation reviews found that is clear without an owner decision; record the rest as decisions for the owner.

**Architecture:** Code fixes are small and local (login logging, the ct-groups snapshot, the failure record, FreeRADIUS accounting). Doc fixes are a separate task on files the code tasks don't touch.

**Tech Stack:** TypeScript/vitest, FreeRADIUS 3.2 config, bash, Markdown.

**Spec:** the owner's request of 2026-12-11 ("Überprüfung von Architektur und Doku über den ganzen Branch ... sauber erledigen, sodass ich nichts mehr machen muss"), the reviews' findings (summarised per task below). Design changes the reviews proposed (resident login service, splitting the refresh service's secrets, dropping the login-path refresh, strict config schemas, thread-pool limit) are owner decisions: Task 6 records them, nothing here implements them.

## Global Constraints

- English in the repo; branch `feature/backend-cleanup`, push allowed, never merge.
- No live ChurchTools or backend calls; tests use the fakes.
- Behaviour for operators may only change where a task says so; every such change is documented.

## Review Focus

1. A login whose log write fails (disk full) must still answer FreeRADIUS exactly once, with the decision it made.
2. A ChurchTools person in no configured group, whose username equals a guest's, must reach ct-guests.
3. A username held by two persons (one member, one not) stays ignored (ambiguous), as before.
4. Accounting requests from access points still get an Accounting-Response after the change.
5. A failed cleanup after a successful refresh must not report the refresh as failed.

---

### Task 1: Logging never changes a login's answer

**Files:** `typescript/src/index.ts` (`createLogger`), `typescript/src/authenticateUser.ts`; test `typescript/tests/authenticateUser.test.ts` (or a new `typescript/tests/loginLogFailure.test.ts`).

- [ ] Failing test: `createLogger("/dev/full")` (Linux; skip elsewhere) — `logger.info("x")` does not throw. And `authenticateUser` with a provider whose `authorize` resolves an accept-like response and a logger whose every method throws: stdout gets exactly one answer line set (the response), no `Auth-Type := Reject`, return 0.
- [ ] Implement: the login logger's destination swallows write errors (wrap `pino.destination` so `write` catches); in `authenticateUser`, the answer is printed exactly once — log calls after printing must not reach the catch that prints a Reject (guard them).
- [ ] Run the suite, commit `Login: a failing log write never changes the answer (disk full)`.

### Task 2: ct-groups keeps only members of configured groups

**Files:** `typescript/src/core/modules/ct-groups/loadGroupsSnapshot.ts`; tests in `typescript/tests/core/modules/ct-groups/loadGroupsSnapshot.test.ts` and the authorize tests.

- [ ] Failing tests: a person with a username but in no configured group is not in the snapshot; `CtGroupsModule.authorize` for that name returns `null` (falls through to ct-guests); a username held by a member and by a non-member is still dropped as ambiguous (warning as before).
- [ ] Implement: after the member loop, drop entries with `groups.length === 0`. Log one info line with the count of kept members (no names).
- [ ] Update docs/ct-groups.md where it describes what the snapshot holds (if it does). Run the suite and the eap `--real` run (scenario 5 still: unknown names cause no ChurchTools request), commit `ct-groups: the snapshot holds members of configured groups only; other persons fall through to ct-guests`.

### Task 3: A failed cleanup doesn't fail a successful refresh

**Files:** `typescript/src/core/cache/LoginRefreshLimits.ts` (`RefreshFailureRecord.clear`); test in the SnapshotCache or LoginRefreshLimits tests.

- [ ] Failing test: a store whose `delete` rejects — `refresh()` resolves (snapshot written) and a warning is logged.
- [ ] Implement `clear()` best-effort like `record()`. Commit.

### Task 4: FreeRADIUS accounting writes no unrotated files

**Files:** `freeradius-configs/default` (accounting section), `docker/compose-login-test.sh`, `docs/testing.md`.

- [ ] Failing check in the container test: send an Accounting-Request (Start) with `radclient` inside the server container to 127.0.0.1:1813 with the test's secret: an Accounting-Response comes back, and `/var/log/freeradius/radacct` does not exist afterwards (today `detail` creates it).
- [ ] Implement: accounting `{ ok  attr_filter.accounting_response }` — `ok` keeps the Accounting-Response; `detail`, `unix`, `exec` go (nothing reads them; they grew without rotation). Comment why.
- [ ] Run eap fake/real and the container test; commit.

### Task 5: Documentation (separate implementer, files disjoint from Tasks 1-4)

**Files:** `README.md`, `docs/setup.md`, `docs/certificates.md`, `docs/ct-groups.md` (except Task 2's lines), `docs/ct-guests.md`, `docs/testing.md` (except Task 4's lines), `docs/security/leak-sweep.md`, `setup/config-reference.jsonc`, `setup/env.example`, `extension/README.md`, `extension/CHANGELOG.md`, `docker/Dockerfile` (comment only), `TODO.md`, the stale root file `commands` (delete).

The documentation review's findings 1-29 and the README TODO replacement, each verified against the code before changing. Highlights: one ordered upgrade checklist from the version on `main`; correct README claims (guest passwords are stored; certificate validation is the devices' job; the Raspberry Pi run is still open); must-haves (exact `backendUrl`, NTP, publicly trusted TLS) in Prerequisites; `backendConfig` must not be in `config.json`; a "Configure the devices" section and a DNS-like CN; `default_days` (the FreeRADIUS sample configs ship 60 days — verified); guest names vs ChurchTools usernames (after Task 2: only members of configured groups shadow a guest); unknown-client hint; log rotation (`copytruncate`); ct-guests enabled without the extension makes the refresh service unhealthy; the healthcheck's start period wording; smaller corrections.

### Task 6: Owner decisions recorded

**Files:** `TODO.md` (a section "Decisions before production"), nothing else.

One entry per proposal the architecture review made that changes design or operator behaviour, with the finding, the options and a recommendation: thread pool / memory per login on a Pi (resident Node service later); the refresh service gets every secret (split the config); cache path outside `/ct-radius/cache/` only warns (make it an error in `refresh`/`health`); drop the login-path refresh; login time budget vs the backend call; one structured log line per login; strict config schemas (typos ignored today); `backendConfig` naming; passphrase handling; dead code and duplication; tagging versions (v1.1.0 / extension-v1.0.0) at the merge.
