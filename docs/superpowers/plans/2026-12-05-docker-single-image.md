# One Docker Image Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the two images and four build scripts with one multi-stage `docker/Dockerfile`, one `setup/build-docker.sh`, Node from the pinned official image, an allowlist `.dockerignore`, a smoke test, and a CI workflow that builds and smoke-tests amd64 and arm64.

**Architecture:** One Dockerfile with the stages `node` (official image, pinned), `base` (Ubuntu 24.04 + CA certificates + the `node` binary), `build` (+ git, npm; compiles ct-radius) and `runtime` (+ FreeRADIUS, unchanged from today's runtime stage). Two shell scripts check the result: `docker/smoke-test.sh` (the built image) and `docker/check-build-context.sh` (what `.dockerignore` lets through). A new workflow `docker.yml` runs both for amd64 and, with QEMU, arm64.

**Tech Stack:** Docker / BuildKit (buildx 0.39 locally), bash, GitHub Actions.

**Spec:** `docs/superpowers/specs/2026-12-05-docker-single-image-design.md`

## Global Constraints

- Node stage: `FROM node:24.23.0-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f AS node` (the multi-platform index digest; amd64 and arm64 both resolve from it).
- Ubuntu stages: `FROM ubuntu:24.04` by tag, no digest.
- FreeRADIUS: the Ubuntu 24.04 package (3.2.x); the runtime stage's FreeRADIUS lines, config copies, `freerad` user (uid and gid 998), `/ct-radius/cache`, `chown -R freerad:freerad /ct-radius`, `WORKDIR /` and `CMD ["freeradius", "-f"]` stay as they are in `docker/ct-radius-server/Dockerfile` today.
- Image name and tag: `ct-radius-server:latest`. No change to `setup/docker-compose.yml`, mounts, `keygen` or `freeradius-configs/`.
- No `sudo` in any script. Scripts start with `#!/usr/bin/env bash` and `set -euo pipefail`.
- Runtime stage has no `npm`, `npx`, `corepack` and no `git`.
- No literal secret or passphrase in any committed file (the pre-commit hook and gitleaks run on every commit): generate test passphrases at runtime.
- GitHub Actions are pinned by commit SHA with the version as a comment, as in the existing workflows; `permissions: contents: read`; no registry login, no push.
- Docker in this session: run docker commands as `sg docker -c "<command>"` (the docker group is not active in the shell yet). The host has no arm64 emulation; arm64 is built only in CI.
- Never write into ct-pass-store or ct-utils; push only `feature/backend-cleanup`; never print or copy `contract.local.json` or `extension/.env`.

## Review Focus

- The build started from another directory (`cd setup && ./build-docker.sh`, as `docs/setup.md` says, or `setup/build-docker.sh` from the root) must give the same image → Task 1 runs both.
- The refresh service runs the image as `user: "998:998"`: `node` must be executable for uid 998, not only root → smoke test runs `node --version` as `998:998`.
- A local file such as `contract.local.json`, `extension/.env`, a log or `.git/` must never be in the build context → `check-build-context.sh` fails on any path outside the allowlist.
- On arm64 the `node` binary must come from the arm64 manifest (an amd64 binary would only fail at login time on a Pi) → CI runs the smoke test on the arm64 image under emulation.
- An operator upgrading from the old two-image setup still has a stale `ct-radius-base` image → `docs/setup.md` says it can be removed with `docker image rm ct-radius-base`; nothing references it any more (Task 3 greps for it).

---

### Task 1: One Dockerfile, `.dockerignore`, build script, smoke test

**Files:**
- Create: `docker/Dockerfile` (from `docker/ct-radius-server/Dockerfile`, with `git mv` so history follows)
- Create: `.dockerignore`
- Create: `docker/smoke-test.sh`, `docker/check-build-context.sh` (both executable)
- Modify: `setup/build-docker.sh`
- Delete: `docker/build.sh`, `docker/ct-radius-base/` (Dockerfile, build.sh), `docker/ct-radius-server/build.sh`

**Interfaces:**
- Produces: `setup/build-docker.sh [docker build args...]` → image `ct-radius-server:latest` (extra args, e.g. `--platform linux/arm64 --load`, go to `docker build`).
- Produces: `docker/smoke-test.sh <image> [platform]` → exit 0 when every check passes, else prints the failed check and exits 1. `platform` (e.g. `linux/arm64`) is passed to every `docker run` as `--platform`.
- Produces: `docker/check-build-context.sh` → builds a throwaway image from the repository root's context and exits 1, naming the offending paths, if any file outside the allowlist is in it.

- [ ] **Step 1: Write `docker/smoke-test.sh`.** Every check runs inside the image (`docker run --rm [--platform P] <image> ...`), nothing is written on the host. Checks, each printing `ok: <name>` or `FAIL: <name>: <what was seen>`:
  - `node --version` equals `v` + the version read from the `FROM node:<version>-bookworm-slim` line of `docker/Dockerfile` (no second copy of the version).
  - the same `node --version` as `--user 998:998`.
  - `command -v npm`, `command -v npx`, `command -v corepack`, `command -v git` each find nothing.
  - `freeradius -v` output contains `FreeRADIUS Version 3.2.`.
  - `id -u freerad` is `998`, `id -g freerad` is `998`, `stat -c %u:%g /ct-radius /ct-radius/cache` gives `998:998` for both.
  - `node /ct-radius/dist/index.js --help` exits 0 and prints `ChurchTools RADIUS Authenticator`.
  - keygen, as `--user 998:998`, in one `sh -c`: make a temp dir, write `CT_GROUPS_MACHINE_CLIENT_KEY_PWD="<random>"` (random from `/dev/urandom`, generated inside the container) to `var.env` there, run `node /ct-radius/dist/index.js keygen --out <tmp>/k.pem --env <tmp>/var.env`; expect exit 0, `stat -c %a` = `600`, first line `-----BEGIN ENCRYPTED PRIVATE KEY-----`.

- [ ] **Step 2: Write `docker/check-build-context.sh`.** It pipes a Dockerfile on stdin (`FROM ubuntu:24.04`, `COPY . /ctx`, `RUN cd /ctx && find . -type f | sort`) to `docker build --no-cache --progress=plain -f - .` from the repository root (found from the script's own location), collects the listed files and fails if any is not one of: `./typescript/package.json`, `./typescript/package-lock.json`, `./typescript/tsconfig.json`, `./typescript/src/**`, `./freeradius-configs/{default,dictionary,eap,ct_answer_cache,inner-tunnel}`. It also fails if `./typescript/src/index.ts` is missing (an allowlist that lets nothing through is wrong too).

- [ ] **Step 3: Run both against today's state to see them fail.**
  Run: `sg docker -c "docker/check-build-context.sh"` → Expected: FAIL, naming e.g. `./contract.local.json` and `./.git/...` (only the path names are printed; do not open the files).
  Run: `sg docker -c "docker/smoke-test.sh ct-radius-server:latest"` → Expected: FAIL (no such image yet).

- [ ] **Step 4: Write `.dockerignore`:** `*` first, then `!` entries for exactly the allowlist of Step 2 (`!typescript/src/**` style), nothing else.

- [ ] **Step 5: `git mv docker/ct-radius-server/Dockerfile docker/Dockerfile` and restructure it** into the stages `node`, `base`, `build`, `runtime` (Global Constraints). `base`: `ubuntu:24.04`, `ca-certificates` via apt with `--no-install-recommends` and the list cleanup, then `COPY --from=node /usr/local/bin/node /usr/local/bin/node`. `build`: from `base`, git as today, plus npm from the `node` stage (`/usr/local/lib/node_modules/npm` and working `npm`/`npx` entries in `/usr/local/bin`), then today's build steps unchanged. `runtime`: from `base`, today's runtime steps unchanged. No `curl`, no nodesource. Keep and update the comments (the git note, why Node comes from the official image).

- [ ] **Step 6: Rewrite `setup/build-docker.sh`** per the Interfaces block; it prints the image name before building. Delete `docker/build.sh`, `docker/ct-radius-base/`, `docker/ct-radius-server/build.sh`.

- [ ] **Step 7: Build twice and check.**
  Run: `sg docker -c "cd setup && ./build-docker.sh"` → Expected: success; the log's "transferring context" is under 2 MB.
  Run: `sg docker -c "setup/build-docker.sh"` (from the root) → Expected: success, all steps cached.
  Run: `sg docker -c "docker/check-build-context.sh"` → Expected: exit 0.
  Run: `sg docker -c "docker/smoke-test.sh ct-radius-server:latest"` → Expected: every line `ok:`, exit 0.

- [ ] **Step 8: Guards and existing tests.**
  Run: `cd typescript && npx vitest run tests/guards` → Expected: PASS (the leak-sweep guard reads every Dockerfile under `docker/`).
  Run: `bash -n setup/build-docker.sh docker/smoke-test.sh docker/check-build-context.sh` and, if installed, `shellcheck` on the three → Expected: no errors.

- [ ] **Step 9: Commit** (`git add -A docker .dockerignore setup/build-docker.sh`), message `Docker: one image from one Dockerfile, Node from the official image, allowlist build context, smoke test`.

### Task 2: CI workflow `docker.yml`

**Files:**
- Create: `.github/workflows/docker.yml`

**Interfaces:**
- Consumes: `setup/build-docker.sh`, `docker/smoke-test.sh <image> [platform]`, `docker/check-build-context.sh` (Task 1).

- [ ] **Step 1: Write `.github/workflows/docker.yml`.** Header comment in the style of the other workflows. Triggers `push` and `pull_request` with paths `docker/**`, `setup/build-docker.sh`, `.dockerignore`, `typescript/**`, `freeradius-configs/**`, `.github/workflows/docker.yml`. `permissions: contents: read`; `concurrency` per ref with cancel as in the other workflows. One job on `ubuntu-latest`:
  - `actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1` with `persist-credentials: false`.
  - `docker/check-build-context.sh`.
  - `setup/build-docker.sh`, then `docker/smoke-test.sh ct-radius-server:latest`.
  - `docker/setup-qemu-action@99012661954931238ded8c8b007157a8430204e1 # v4.4.0` with `platforms: arm64`.
  - `docker/setup-buildx-action@f87e5991a6d7451dcb8d9637bfbc97413f497069 # v4.4.1`.
  - `setup/build-docker.sh --platform linux/arm64 --load -t ct-radius-server:arm64`, then `docker/smoke-test.sh ct-radius-server:arm64 linux/arm64`.

- [ ] **Step 2: Check it locally** as far as possible: `python3 -c "import yaml,sys; yaml.safe_load(open('.github/workflows/docker.yml'))"` → no error; every `uses:` line is pinned to a 40-character SHA with a `# vX` comment.

- [ ] **Step 3: Commit, push `feature/backend-cleanup`, and watch the run.**
  Run: `git push origin feature/backend-cleanup`, then `gh run list --branch feature/backend-cleanup --limit 5` and `gh run watch <id> --exit-status` for the `Docker` run of the pushed commit.
  Expected: Docker, ct-radius, Extension, Secrets all green. If arm64 fails, read `gh run view <id> --log-failed` and fix in this task.

### Task 3: Documentation

**Files:**
- Modify: `docs/setup.md` (section "Building the docker container", upgrade steps around line 38)
- Modify: `TODO.md` (Real-world checks: the Docker build item)
- Modify: `docs/testing.md` (the test-layer table)

- [ ] **Step 1: `docs/setup.md`.** "Building the docker container": run `./build-docker.sh` in `setup/` (or `setup/build-docker.sh` from anywhere) as a member of the `docker` group, otherwise with `sudo`; it builds one image `ct-radius-server:latest` (amd64 or arm64, whatever the machine is); on a Raspberry Pi the first build takes several minutes and needs internet access (Ubuntu packages, the Node image, npm, the ct-utils git dependency). Upgrade steps: after the rebuild the old `ct-radius-base` image is no longer used and can be removed with `docker image rm ct-radius-base`.

- [ ] **Step 2: `docs/testing.md`.** Add a row to the test-layer table: "Docker image | the image builds for amd64 and arm64, has the pinned Node, FreeRADIUS 3.2, uid 998, a working `keygen`; the build context holds only the allowlisted files | `docker/check-build-context.sh`, `setup/build-docker.sh`, `docker/smoke-test.sh ct-radius-server:latest` | CI (`docker.yml`)".

- [ ] **Step 3: `TODO.md`.** Turn the "Build the Docker images" item into done for what CI now proves (build amd64 and arm64, git dependency, smoke test), and keep open what it does not: the root-run chown of snapshot files inside a running container, a real build on a Raspberry Pi, the `docs/setup.md` walkthrough.

- [ ] **Step 4: Check for stale references.**
  Run: `git grep -n "ct-radius-base\|docker/build.sh\|ct-radius-server/build.sh\|ct-radius-server/Dockerfile\|nodesource" -- ':!docs/superpowers/'`
  Expected: only the new removal hint in `docs/setup.md` and history notes in `TODO.md`.

- [ ] **Step 5: Commit and push** (`git add docs/setup.md docs/testing.md TODO.md`), message `Docs: one Docker image, build script, smoke test`; check that the Secrets workflow stays green.
