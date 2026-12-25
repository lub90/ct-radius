# Wizard rights plan (#52)

**Spec:** docs/superpowers/specs/2026-12-25-wizard-rights-design.md. Executed natively, test-first.

- [ ] 1. Rights table and check `[security-critical: authorization] (point A)`
- [ ] 2. Planner: `session.confirmed`, session group before the stored one
- [ ] 3. Prefilled group and person pages
- [ ] 4. `grants.ts`, `useGrantConfirm.ts`, `finishSetup(…, accessRevision)`, "Reparieren" `[security-critical: authorization] (point A)`
- [ ] 5. Demo data, browser tests (written, not run), docs, changelog

Review focus: only the second of three dialogs declined; `access` changed while a dialog is open; new managers group
without members; stored group deleted; a group name that looks like another one.
