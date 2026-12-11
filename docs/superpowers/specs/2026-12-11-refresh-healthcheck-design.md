# Healthcheck for ct-radius-refresh — design

Approved by the owner on 2026-12-11 (approach A, 45 minutes, 5 minutes after a restart).

## Why

Since logins never load ChurchTools for an unknown name, new people, changed usernames and guest changes reach
FreeRADIUS only through the `ct-radius-refresh` service (every 900 s) or `refresh-now.sh`. If that refresh keeps
failing (token revoked, missing right, ChurchTools unreachable) or the service stops, known people still get in from
the old lists, so nobody notices until a new person can't log in. The only trace today is an ERROR line in the
container log. The failure must show up in Docker's health status, where `docker compose ps` and monitoring tools see
it.

## Goals

- `ct-radius-refresh` becomes `unhealthy` when, for any configured module, the snapshot
  - is missing,
  - was made for another config (the module's `isCurrent` check is false, e.g. changed groups), or
  - is older than 45 minutes (about three refreshes in a row failed; the first version of this spec said two).
- After a (re)start the service has 5 minutes before a failed check counts.
- The check never calls ChurchTools or the backend, and prints no secret.
- Operators can read the status and know what to do.

## Non-goals

- No notification (mail, webhook) and no automatic restart; the owner chose the Docker status for now. Both are
  issue #4 (low priority).
- No healthcheck on `ct-radius-server` (FreeRADIUS keeps serving known people; "unhealthy" there would mislead).

## Approaches

- **A, chosen:** a `health` command of ct-radius reads the snapshots and is the compose healthcheck of
  `ct-radius-refresh`. It checks exactly what logins need, whatever the cause.
- B, not chosen: the refresh loop writes a timestamp file and a shell check reads its age. A second source of truth;
  a wrong config or a deleted snapshot would go unnoticed.
- C, not chosen: the healthcheck on the login container. It would mark a working FreeRADIUS as unhealthy.

## Design

- **Command:** `node /ct-radius/dist/index.js health --config <path> [--env <path>] [--max-age-minutes <n>]`,
  default 45; a positive number (fractions allowed, so tests can use a short limit). Exit 0 if every configured
  module's snapshot is present, current for the config and young enough, else 1. One line per module on stdout
  (module, age in minutes or the problem), no secrets. It reads the same snapshot files and `isCurrent` checks the
  logins use; it neither refreshes nor takes the refresh lock.
- **Compose** (`setup/docker-compose.yml`, service `ct-radius-refresh`): a `healthcheck` running that command,
  `interval: 5m`, `start_period: 5m`, `timeout` and `retries` left to the builder (retries 1 means unhealthy at the
  first failed check after the start period).
- **Docs:** `docs/setup.md` (how to read the status with `sudo docker compose ps`, what `unhealthy` means, what to
  check: the refresh log, `refresh-now.sh`), the upgrade note (copy the healthcheck block into an existing
  `docker-compose.yml`), `docs/testing.md`, `TODO.md`.
- **Tests:**
  - Unit tests of the command: healthy, missing snapshot, stale snapshot, snapshot of another config, a module that
    is not configured is not checked, no ChurchTools request, exit codes, invalid `--max-age-minutes`.
  - `docker/compose-login-test.sh`: the refresh service turns `healthy`; with the fakes' ChurchTools down and a short
    limit set in the test override, it turns `unhealthy`. The override shortens interval, start period and limit;
    the shipped command stays the same otherwise.
  - The guard that the healthcheck in `setup/docker-compose.yml` runs the `health` command with the paths of the
    refresh loop (like `refreshNow.test.ts` does for `refresh-now.sh`).

## Left to the builder

Where the command lives (next to `refresh.ts`), how the provider exposes snapshot status without loading secrets it
does not need, the exact output format, healthcheck `timeout`/`retries`.
