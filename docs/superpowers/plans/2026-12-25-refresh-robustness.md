# Refresh robustness plan (#55)

**Spec:** docs/superpowers/specs/2026-12-25-refresh-robustness-design.md. Executed natively, test-first.

- [ ] 1. `core/cache/snapshotAge.ts` and both schemas `[security-critical: config]`
- [ ] 2. `SnapshotCache.rejectAfterMs` `[security-critical: auth] (point A)`
- [ ] 3. `NoUsableGuestError(total, presentIds)`, `meta.valueIds`, `keepAfterFailure` `[security-critical: auth] (point A)`
- [ ] 4. Docs, config reference, changelog

Review focus: list exactly at the limit; refresh by another process meanwhile; login (not the job) sees the shrunk list
at once; list without IDs; clock set back.
