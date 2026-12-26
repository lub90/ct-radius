# Guest VLAN rules: extension, server and example config agree (#53)

> Status: approved by the owner, 2026-12-25.

## Intent

The example config, the server and the guest form lead to the same result, and an admin sees which guests have no VLAN.

## Changes

1. **Example config** (`setup/config.json`, `setup/config-reference.jsonc`, the example in `docs/ct-guests.md`):
   `vlansRequired: true`, `allowedVlans: [40, 50]`. VLAN 30 leaves the list because the example uses it as the
   members' default VLAN. Existing configs and the schema stay as they are.
2. **Refresh:** with `vlansRequired: false`, each load of the guest list logs one `info` line naming the unexpired
   guests without a VLAN. No line when there are none. With `true` the existing warning per guest stays.
3. **Guest form:** a stored VLAN is always shown, also when the settings offer no VLANs, and saving never drops it
   unless the user picks "no VLAN".
4. **Docs:** a table with every combination of `vlansRequired` (server) and `vlanRequired` (extension).

## Tests

The refresh line (some, none, expired, `vlansRequired: true`), the example configs against the real schemas including
the rule that no guest VLAN is a member VLAN, the form with a stored VLAN and an empty list.
