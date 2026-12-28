# ct-radius

FreeRADIUS server in Docker that lets church members log in to WiFi and LAN with ChurchTools-managed
credentials (`typescript/`, `freeradius-configs/`, `docker/`, `setup/`), plus a ChurchTools extension for
guest access (`extension/`).

## Project settings

- Issue tracker: GitHub issues
- Merge mode: pull request
- Pushing: always allowed
- CI: GitHub Actions
- Review gates: security, test
- Security policy: SECURITY.md

## Project rules

- Architecture, time limits and security invariants: `docs/architecture.md`. Attacks, defenses and accepted risks:
  `docs/threat-model/README.md`. Keep both current when a change touches them.
- Test layers, what CI runs and what is run by hand: `docs/testing.md`. The contract runs talk to a real
  ChurchTools instance: only the test instance, never a production one.
- `typescript/` and `extension/` are separate npm packages: run the tests, the type check and `npm run lint` in
  each. The extension imports code from `typescript/`, so it needs `npm ci` in both.
- Commits need the hook from `bash scripts/install-hooks.sh` (gitleaks and the private-terms check).
- `main` and `develop` take pull requests only (GitHub ruleset, merge commits), also with `Pushing: always allowed`:
  that setting covers issue branches only. Required checks: `docs/testing.md`, "Required checks".
- Release: a pull request from `develop` into `main`, merged as a merge commit, then the tag on that commit. Tags:
  `v*` for the server, `extension-v*` for the extension. A pushed release tag can't be moved or deleted.
- Hotfix: branch `fix/<n>-<slug>` off `main`, two pull requests (into `main` and into `develop`), then the tag on
  `main`. Merges, releases and tags only when the owner says so.
