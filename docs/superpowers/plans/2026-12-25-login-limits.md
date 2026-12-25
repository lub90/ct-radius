# Limits of failed logins: plan (#51)

Spec: `docs/superpowers/specs/2026-12-25-login-limits-design.md`

- [x] Task 1 `[security-critical: auth]` (point A): ct-radius marks real rejects and names the account
  (`RadiusResponse.decidedFor`, `CtAuthProvider`, `authenticateUser`); unit tests for all spellings and exit codes.
- [x] Task 2 `[security-critical: auth]` (point A): counters and policies in FreeRADIUS, `inner-tunnel`; scenarios 22 to
  28 in `run-eap-tests.sh`.
- [x] Task 3: `max_servers`, compose limits from a measurement; smoke test, build context, guard.
- [x] Task 4: docs, changelog.
