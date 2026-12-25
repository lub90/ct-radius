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

- Test layers, what CI runs and what is run by hand: `docs/testing.md`. The contract runs talk to a real
  ChurchTools instance: only the test instance, never a production one.
- `typescript/` and `extension/` are separate npm packages: run `npm ci`, the tests and the type check in each.
- Commits need the hook from `bash scripts/install-hooks.sh` (gitleaks and the private-terms check).
