# Log rotation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The shipped setup creates and, after a question, installs a logrotate file for both logs.

**Architecture:** A template in `setup/`, filled in by `generate-necessary-files.sh`, installed by `set-permissions.sh`.

**Tech Stack:** bash, logrotate, vitest (guards), `docker/compose-login-test.sh`

**Spec:** `docs/superpowers/specs/2026-12-29-log-rotation-design.md`

## Global Constraints

- Retention `rotate 30`, target `/etc/logrotate.d/ct-radius`, mode 644, owner root.
- Existing files are never overwritten. No answer to the question means no.

## Review Focus

- A folder path with a space, `&` or a relative path: the file names the real absolute path (Task 1).
- A folder path with a quote or glob character: warning, no broken file (Task 1).
- The operator has an own `/etc/logrotate.d/ct-radius`: it stays (Task 2).
- `set-permissions.sh` called from a script without an answer: ends with 0, installs nothing (Task 2).
- Logins after a rotation still reach `radius.log` (Task 3).

### Task 1: template and generate-necessary-files.sh

**Files:** Create `setup/logrotate.conf`; modify `setup/generate-necessary-files.sh`; test `typescript/tests/guards/logRotation.test.ts`

- [ ] Failing tests: absolute paths in the file (also relative input, space, `&`); not overwritten; refused characters; directives
- [ ] Implement; tests pass; commit

### Task 2: set-permissions.sh installs it [security-critical: root-owned config from a user's folder] (point A)

**Files:** Modify `setup/set-permissions.sh`; same test file

- [ ] Failing tests (fake `sudo` on PATH, `LOGROTATE_DIR`): `y` installs the shown text; empty, `n` and end of input install nothing, exit 0; identical file asks nothing; other file stays; missing file or folder is named; failed `sudo install` is reported
- [ ] Implement; tests pass; commit; review point A

### Task 3: real logrotate in the compose test, docs

**Files:** Modify `docker/compose-login-test.sh`, `docs/setup.md`, `docs/testing.md`, `docs/architecture.md` if it names the files, `docs/superpowers/specs/README.md`, `CHANGELOG.md`

- [ ] Check 13: rotate with the installed file, then a login writes into the emptied `radius.log`
- [ ] Docs with the recommended retention and the step for existing installations; commit

### Task 4: findings of the reviews at point B

- [ ] Tests, then fixes: exactly the shown text is installed; default target; `?` and newline in the path; dangling symlink; unreadable file; failed installation keeps the permissions; failed write in generate; host without logrotate
- [ ] Check 13: group-writable folder, no hole in both logs, own message when logrotate can't be installed
- [ ] Docs: delete older copies after lowering `rotate`, moved folder, proof of a working rotation, hourly timer
