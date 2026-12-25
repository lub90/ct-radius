# Guest VLAN rules plan (#53)

**Spec:** docs/superpowers/specs/2026-12-25-guest-vlan-rules-design.md. Executed natively, test-first.

- [ ] 1. Server: `noteGuestsWithoutVlan(guests, rules, logger)` in `loadGuestsSnapshot.ts`; tests in `loadGuestsSnapshot.test.ts`
- [ ] 2. Example configs `[security-critical: network separation]`; guard in `tests/guards/configs.test.ts`
- [ ] 3. Form: `vlanField(settings, storedVlan?)`; tests in `guestRules.test.ts` and `GuestFormView.test.ts`
- [ ] 4. Docs and both changelogs

Review focus: VLAN 0 stored with an empty list; all guests expired; permanent guest without a VLAN; `assignedVlan: null`.
