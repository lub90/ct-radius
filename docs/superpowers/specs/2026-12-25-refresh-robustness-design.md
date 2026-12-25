# Refresh: unusual lists and long outages (#55)

> Status: approved by the owner, 2026-12-25.

## Maximum age of a list

- New optional setting `rejectAfterSnapshotAgeSeconds` in `ct-groups` and `ct-guests`, next to `maxSnapshotAgeSeconds`.
  Default: 86400 (24 hours), or `maxSnapshotAgeSeconds` if that is larger, so every existing config still loads.
- A login that finds an older list and can't refresh it is rejected with an `error` line naming the age and the limit.
  This is an internal error (exit code 1), not a reject of the user.
- A value below `maxSnapshotAgeSeconds` is a configuration error.
- With `ct-groups` before `ct-guests` in `modules`, a member list that is too old stops guests as well, exactly as a
  missing one does today: without it nobody can tell whether a name belongs to a member.
- A list dated more than 5 minutes in the future has no usable age: the next login reloads it, it is refused if that fails,
  and the healthcheck reports it.
- An answer FreeRADIUS already holds stays valid for up to 15 minutes.

## A guest list without any usable record

- The snapshot stores the ChurchTools value ID of each guest (`meta.valueIds`).
- When no record is usable, the refresh still fails and the old list stays, but without the guests whose record no longer
  exists. The list keeps its `createdAt`, so the healthcheck and the maximum age count on.
- A list written before this version has no IDs; it stays as it is until the next successful refresh.

## Structure

`SnapshotCache` gets `rejectAfterMs` and `keepAfterFailure(error, snapshot)`, which returns the entries to keep. The
settings shared by both modules are in `core/cache/snapshotAge.ts`.
