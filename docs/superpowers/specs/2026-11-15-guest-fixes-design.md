# Guest fixes: VLAN rules, VLAN 0, guest form (Short design)

> **Superseded in part:** the VLAN field and the example config (`2026-12-25-guest-vlan-rules-design.md`) and lists
> without a usable record (`2026-12-25-refresh-robustness-design.md`).

> Status: draft for approval, 2026-11-15. Branch `feature/backend-cleanup`. Found in the review of tests and
> architecture after the "fewer ChurchTools calls" work.

## Intent

Guests created in the extension must be able to log in whenever the admin's settings allow it, and when they can't,
the admin must see why. Today several cases fail quietly or show the wrong reason, and setups without VLANs can't
create guests at all.

## Rules (owner's decisions)

- `allowedVlans` empty means **no VLAN is allowed**: a guest must then have no VLAN. (The docs said "empty = no
  restriction"; the docs are wrong, the code is right.)
- `vlansRequired: true` means every guest must have a VLAN from `allowedVlans`; `false` means a guest may have one
  from the list or none.
- **Both places stay:** `allowedVlans`/`vlansRequired` in ct-radius' `config.json` and `allowedVlans`/`vlanRequired`
  in the extension's settings.
- **VLAN 0 is a valid VLAN** and must work like any other (owner uses it).

## Changes

**ct-radius (typescript/)**

1. **Startup error** when ct-guests has `vlansRequired: true` and an empty `allowedVlans`; the message names both
   settings.
2. **`assignedVlan: null` means "no VLAN"** (the extension has saved guests that way).
2a. **Faulty single entries are skipped and logged, in both modules (owner's decision).** A guest record that is
   still invalid, and in ct-groups a group-member entry without a usable `personId`/`groupMemberStatus`, is **skipped
   with an `error` log** (guest: the username, or the value ID if there is none; member: the group ID and the entry's
   position) instead of failing the whole refresh. Persons without username or valid ID are already skipped with a
   warning (unchanged). *(Changes part two's "an invalid entry fails the refresh".)*
   *Designer's call, so a changed ChurchTools format can't silently reject everyone:* the refresh still **fails**
   (old snapshot kept, error logged) when an answer isn't a list at all, or when a non-empty list has **no** usable
   entry (every guest record invalid; every member entry of a group invalid; zero persons, as today).
3. **A VLAN rule violation is a normal reject** (`RejectResponse` plus an `info` log naming the guest and the rule),
   like an expired guest — not an exception logged as an internal error.
4. **Consistency warning:** when the guest refresh loads the list, it logs a `warning` for each guest whose VLAN
   ct-radius' config would reject (not in `allowedVlans`, or none while `vlansRequired`), so the admin sees the
   mismatch before the guest tries.
5. **VLAN 0:** every place that treats a VLAN ID as truthy treats `0` as a VLAN: `RadiusResponse.formatVlan` (today
   drops `0`), ct-groups' VLAN assignment (`defaultVlan: 0`, an assignment to VLAN 0, a requested VLAN 0), ct-guests,
   and the FreeRADIUS `inner-tunnel` guard (`if (&control:Ct-Tunnel-Private-Group-Id)` must be true for value 0 —
   verify; switch to an existence check if not).

**Extension (extension/)**

6. **VLAN field:** shown only when `allowedVlans` isn't empty; required only when `vlanRequired` is on. A guest
   without a VLAN is saved **without** `assignedVlan` (never `null`).
7. **Password character set:** the form rejects a password with a character ct-radius would refuse, using the same
   set as `typescript/src/types/isAllowedString.ts` (one source, not a copy), and says which characters are allowed.
   Generated passwords use only that set.
8. **Local times:** the validity fields show and read local time both ways (today they show UTC in a local-time field,
   and saving an edit shifts the window by 1–2 hours).
9. **Secure randomness:** username and password generation use `crypto.getRandomValues` instead of `Math.random`.

**Docs**

10. `docs/ct-guests.md`: the VLAN rules above (empty list = no VLAN allowed, the startup error, VLAN 0 allowed, the
    consistency warning, a skipped invalid guest is logged).

## Approach

One sensible way: fix each place where it lives, reusing ct-radius' character set in the extension (the extension
already imports from `typescript/src` by relative path today; the shared-package cleanup is a separate later piece
of work). Alternatives dropped: making an empty list mean "no restriction" (owner decided against it); keeping only
one place for the VLAN settings (owner wants both).

## Tests

Local only.

- ct-radius unit tests: startup error; `null` VLAN accepted as none; invalid guest skipped while the others load;
  invalid member entry skipped while the group's other members load; all entries invalid → refresh fails;
  each VLAN rule gives a `RejectResponse` with an `info` log; consistency warning; VLAN 0 for a guest, for
  `defaultVlan`, for an assignment and for a requested VLAN, and in `formatVlan` output.
- FreeRADIUS script (`freeradius-configs/tests/run-eap-tests.sh`): a scenario with VLAN 0 that expects
  `Tunnel-Private-Group-Id` "0" in the final accept.
- Extension: vitest unit tests for the extracted pure functions (VLAN field visibility/required, password check,
  local-time conversion both ways, generators only produce allowed characters). Adding vitest to the extension is part
  of this change; broader extension test layers belong to the test-layer design.

## Left to the builder

Where the pure functions move to in the extension; exact log wording; how the startup error is surfaced (zod refine
or constructor check).
