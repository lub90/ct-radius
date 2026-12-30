# Design specs

Each spec is the design of one piece of work at the time it was built. They are history: names, paths and versions in
them may have changed since. The current state is in [architecture.md](../../architecture.md), the
[threat model](../../threat-model/README.md) and the pages in `docs/`. The status lines at the top ("draft", "for
approval") are from the time of writing; all of these specs are built.

| Spec | Superseded in |
| --- | --- |
| [Backend cleanup](2026-11-15-backend-cleanup-design.md) | what is cached (accept attributes, login limits), the secrets file (now `.env`), the Docker build (single image) |
| [Fewer ChurchTools calls](2026-11-15-fewer-churchtools-calls-design.md) | unknown names; old lists (refresh robustness) |
| [Guest fixes](2026-11-15-guest-fixes-design.md) | VLAN field and example config (guest VLAN rules); lists without a usable record (refresh robustness) |
| [Test layers](2026-11-15-test-layers-design.md) | credentials of the contract runs (contract credentials) |
| [Contract credentials](2026-11-21-contract-credentials-design.md) | |
| [Frontend rework](2026-11-21-frontend-rework-design.md) | rights table and wizard re-run (wizard rights); saving guests (guest saving) |
| [ct-utils and leak sweep](2026-11-27-ct-utils-and-leak-sweep-design.md) | the inventory, now in [leak-sweep.md](../../security/leak-sweep.md) |
| [Docker: single image](2026-12-05-docker-single-image-design.md) | |
| [Issues #5 and #6](2026-12-11-issues-5-6-design.md) | |
| [Refresh healthcheck](2026-12-11-refresh-healthcheck-design.md) | |
| [Accept attributes](2026-12-25-accept-attributes-design.md) | |
| [Guest saving](2026-12-25-guest-saving-design.md) | |
| [Guest VLAN rules](2026-12-25-guest-vlan-rules-design.md) | |
| [Login limits](2026-12-25-login-limits-design.md) | |
| [Refresh robustness](2026-12-25-refresh-robustness-design.md) | |
| [Wizard rights](2026-12-25-wizard-rights-design.md) | |
| [Log rotation](2026-12-29-log-rotation-design.md) | |
