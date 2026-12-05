# One Docker image, one build script (design, short)

Date: 2026-12-05. Branch `feature/backend-cleanup`. Status: approved by the owner 2026-12-05.

## Intent

Operators build the ct-radius image themselves, on their own machine (often a Raspberry Pi, arm64). Today that takes
two images (`ct-radius-base`, then `ct-radius-server`) and four scripts (`setup/build-docker.sh` → `docker/build.sh`
→ `sudo` two `build.sh`). The base image is a relic: the server Dockerfile is multi-stage and nothing else uses the
base. The goal is one image built by one command, Node from a pinned official build instead of `curl | bash`, and
the arm64 build checked before anyone runs it on a Pi.

## Goals

- One Dockerfile, one image `ct-radius-server:latest`, built by `setup/build-docker.sh` from any directory.
- Node 24 from the official `node` image, version and digest pinned, copied into the Ubuntu stages.
- FreeRADIUS stays the Ubuntu 24.04 package (3.2.5, the tested version).
- The image builds for amd64 and arm64, checked in CI.
- A short smoke test of the built image, the same locally and in CI.

## Non-goals

- Prebuilt images on a registry (TODO, later; the Dockerfile must not stand in its way).
- Any change to `setup/docker-compose.yml`, the image name, the mounts, `keygen`, or the FreeRADIUS configs.
- The real-world checks of TODO.md (phones, access points, root-run chown in a running setup).

## Anti-goals

- An operator command that changes beyond "run `setup/build-docker.sh`".
- Secrets or local files (contract credentials, `extension/.env`, the contract cache) reaching the build context or
  the image.

## Approaches (decided 2026-12-05)

- **A, chosen:** one Dockerfile with the stages `base` (Ubuntu 24.04 + Node), `build`, `runtime`; one script. The
  owner added: Node from the official image, not from nodesource.
- B: keep two images, fix only the scripts. Rejected: the second image adds a failure mode and no benefit.
- C: base everything on the official Debian `node` image. Rejected: FreeRADIUS would move from the tested Ubuntu
  3.2.5 to Debian's package (3.2.1 on Debian 12).

## Design

- **`docker/Dockerfile`** (my call: one image needs no subfolder). Stages:
  - `node`: `FROM node:24.23.0-bookworm-slim@sha256:<digest>` (my call: exact version and digest, bumped by hand like
    the lockfiles). Official Node builds need glibc >= 2.28; Ubuntu 24.04 has 2.39.
  - `base`: `FROM ubuntu:24.04` (my call: tag, not digest, so a rebuild picks up Ubuntu's security updates), CA
    certificates, and the `node` binary copied from the `node` stage.
  - `build`: `base` + git + npm/npx (copied from the `node` stage); `npm ci`, `npm run build`, `npm prune --omit=dev`,
    as today.
  - `runtime`: `base` + FreeRADIUS and everything the current runtime stage does, unchanged. No npm, no git (my call:
    nothing at runtime runs npm).
- **`.dockerignore`** at the repository root, as an allowlist: ignore everything, then allow only what the Dockerfile
  copies (`typescript/package*.json`, `typescript/tsconfig.json`, `typescript/src/`, `freeradius-configs/` without its
  `tests/`). Today the context is the whole repository (482 MB): besides `node_modules` and build output it holds
  the local `contract.local.json` and `extension/.env`, local logs, the FreeRADIUS test cache (test certificates and
  passwords), the ct-pass-store copy of the contract cache, `.git/` and `.superpowers/`. None of it is copied into
  the image today, but all of it goes to the Docker daemon and its build cache, and one careless `COPY . .` would put
  it into the image.
- **`setup/build-docker.sh`**: `#!/usr/bin/env bash`, `set -euo pipefail`, goes to the repository root from its own
  location, runs `docker build -f docker/Dockerfile -t ct-radius-server:latest "$@" .`. No `sudo` inside; extra
  arguments pass through (e.g. `--platform linux/arm64`, `--no-cache`).
- **Removed:** `docker/build.sh`, `docker/ct-radius-base/`, `docker/ct-radius-server/` (its Dockerfile moves).
- **`docker/smoke-test.sh <image>`** (my call): checks the built image without ChurchTools or secrets.
  - `node --version` is the pinned version; `npm` is absent.
  - `freeradius -v` reports 3.2.
  - The user `freerad` has uid and gid 998; `/ct-radius` belongs to it.
  - `node /ct-radius/dist/index.js` starts and prints its usage.
  - `keygen` writes a key with mode 600 into a temporary folder, from a temporary `var.env` with an invented
    passphrase.
- **CI** (my call): a new workflow `docker.yml` on changes to `docker/**`, `setup/build-docker.sh`, `.dockerignore`,
  `typescript/**` and `freeradius-configs/**`. It builds amd64 and runs the smoke test, then builds arm64 with QEMU
  (no push, no registry login) and runs the smoke test under emulation. The developer machine needs no arm64
  emulation.
- **Docs:** `docs/setup.md` "Building the docker container" (one script; run it as a member of the `docker` group or
  with `sudo`; how long it takes on a Pi), the upgrade steps, TODO.md.

## Left to the builder

- The exact `COPY` lines for Node and npm (binary, `lib/node_modules/npm`, the `npm`/`npx` links).
- The CI layout (one job or two, BuildKit cache settings).
- The digest of `node:24.23.0-bookworm-slim` at the time of writing.

## Verification

- Local: `setup/build-docker.sh`, then `docker/smoke-test.sh ct-radius-server:latest` (amd64).
- CI: the new workflow green for amd64 and arm64; the existing workflows stay green (the leak-sweep guard reads every
  Dockerfile under `docker/`).
