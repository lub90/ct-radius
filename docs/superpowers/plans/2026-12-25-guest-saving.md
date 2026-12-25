# Saving guests plan (#56, #57)

**Spec:** docs/superpowers/specs/2026-12-25-guest-saving-design.md. Executed natively, test-first.

- [ ] 1. `saveGuest(store, guest, opened: { valueId, raw } | null): Promise<SaveGuestResult>`; `RadiusStore.restoreGuest(valueId, raw)`
- [ ] 2. Form: results as messages, reload; German and English texts
- [ ] 3. `duplicateIds(entries): Set<number>` and the mark in the list
- [ ] 4. Docs and changelog

Review focus: own record gone or changed at the second check; second read fails; undo fails; three guests of one name;
faulty record as a namesake.
