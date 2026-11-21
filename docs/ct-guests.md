# ct-guests module

The `ct-guests` module enables temporary WiFi access for people who are **not part of your ChurchTools installation**. This is useful for situations where external individuals need short‑term network access, such as:

- guest worship leaders or musicians  
- visiting preachers  
- contractors and handymen  
- seminar or workshop participants  
- event helpers  
- external teams using your facilities  

Instead of creating full ChurchTools accounts for these people, your staff (e.g., secretary, chief technician, event coordinator) can create **guest WiFi accounts** through an associated ChurchTools extension. These guest accounts:

- have a username and password  
- are valid only for a defined time window  
- may optionally be assigned to a specific VLAN 
- do **not** require the guest to exist as a ChurchTools person  

The `ct-guests` module integrates this guest‑user workflow into ct-radius, ensuring that temporary WiFi access is secure, auditable, and easy to manage.

## Setup

*To be added, once the extension is implemented in a first version...*

Note: FreeRADIUS caches a successful answer per username for 15 minutes (see the answer cache in [ct-groups](ct-groups.md)). A guest past their end date can therefore still connect for up to 15 minutes after their last successful login (see [How long changes take](ct-groups.md#how-long-changes-take)); restart the container to drop all cached answers immediately.

## How long changes take

The guest list is reloaded every 15 minutes by the refresh job, and a login with a name that isn't in the list reloads it once. Guest validity (`valid.from`/`valid.to`) is checked at every login. For guests this means:

| Change | Takes effect |
| --- | --- |
| New guest | immediately (unknown name triggers a reload) |
| Password set for the first time | immediately |
| Password changed, new one used | immediately (FreeRADIUS' retry path) |
| Old password after a change | up to 15 min, unless the new one is used first |
| New guest whose username was already tried in the last 15 minutes | up to 15 min (the name is remembered as unknown) |
| Guest deleted | up to ~30 min (refresh job 15 + FreeRADIUS 15) |

Guests past their end date can still connect for up to 15 minutes after their last successful login (FreeRADIUS' answer cache). See the [full table](ct-groups.md#how-long-changes-take).

## Permanent access

A guest without an end date (`valid.to` is `null`) has permanent access: it stays valid from its start date until the guest is deleted. This is meant only for devices without a ChurchTools person (e.g. a TV or a printer).

Rollout: Update the ct-radius server to 1.1.0 before creating permanent guests. An older server reads them as expired since 1970 and rejects them without a log entry.

## Configuration

Below is a complete example configuration for the `ct-guests` module:

```json
{
  // Base config of ct-radius including module definition
  ...
  // ct-guests definition starts here
  "ct-guests": {
    "cachePath": "/ct-radius/cache/guest-cache.sqlite",
    "unknownNameSeconds": 900,
    "maxSnapshotAgeSeconds": 3600,
    "vlansRequired": false,
    "allowedVlans": [
      30,
      40
    ]
  }
}
```


### Configuration Reference

-  **cachePath**: Path to the SQLite file that holds the snapshot of the guest list retrieved from the ChurchTools extension. The `refresh` job writes it and logins read it, so authentication stays fast and keeps working if ChurchTools is temporarily slow or unavailable. For the Docker container it lives on the shared volume under `/ct-radius/cache/`; do not change it, and make sure an existing config uses this path (see the [upgrade steps](./setup.md#upgrading-from-an-earlier-version)).

-  **unknownNameSeconds**: How long a name that is not a guest is remembered as unknown. Optional, default `900` (15 minutes).

-  **maxSnapshotAgeSeconds**: A guest list older than this triggers a reload on the next login; if the reload fails, the old list is kept and an `error` is logged. Optional, default `3600` (60 minutes).

-  **cacheTimeout** (deprecated): No longer used. It is still accepted so that old configs keep loading, but ct-radius logs a warning. Remove it.

-  **vlansRequired**: Determines whether every guest must have a VLAN assigned. If set to `true`: every guest needs a VLAN ID out of the list of `allowedVlans`; a guest without a VLAN is **rejected**. This is useful in environments where VLAN separation is mandatory for security. If set to `false`: VLAN assignment is optional. A guest may have a VLAN from the list of `allowedVlans` or none at all. Setting `true` together with an empty `allowedVlans` is a configuration error (see below).

-  **allowedVlans**: A list of VLAN IDs that guest users are permitted to use. **Any VLAN assigned to a guest must be included in this list**, otherwise the guest is rejected. This restricts guests to a safe subset of your network (e.g., only VLAN 30 and 40). **An empty list means that no VLAN is allowed**: guests must then have no VLAN. It does not mean "no restriction". VLAN `0` is a valid VLAN and works like any other ID.

## VLAN rules and checks

- **Startup check:** if `vlansRequired` is `true` and `allowedVlans` is empty, ct-radius refuses the configuration with the message "vlansRequired is true but allowedVlans is empty: no guest could ever log in. Add VLANs to allowedVlans or set vlansRequired to false." The error stops all of ct-radius, not only the guest module, so member logins fail too until it is fixed.
- **Rejects:** a guest whose VLAN breaks a rule (no VLAN while `vlansRequired`, or a VLAN that is not in `allowedVlans`) gets a normal reject, like an expired guest. An `info` line in the log names the guest and the rule.
- **`null` means no VLAN:** a guest saved with `assignedVlan: null` is treated like a guest without a VLAN.
- **Warnings at refresh:** whenever the guest list is loaded, ct-radius logs a `warning` for each guest it would reject because of the VLAN rules (e.g. `Guest 'guest-anna' has VLAN 50, which is not in allowedVlans: this guest will be denied`). Expired guests are not warned about. A guest whose password contains characters ct-radius does not accept also gets a warning (naming the guest, never the password), since that guest could not log in.
- **Faulty records:** a guest record that is invalid is skipped and logged as an `error` (naming the username, or the value ID if there is none); the other guests still load. The refresh fails (the old list is kept) only if the answer is not a list, or if the list has entries but none of them is usable. An empty list is valid.

## The extension form

The guest form in the ChurchTools extension follows the extension's own VLAN settings (`allowedVlans` and `vlanRequired`):

- The VLAN field is shown only when its `allowedVlans` list is not empty, and is required only when `vlanRequired` is on. A guest without a VLAN is saved without `assignedVlan`.
- The password may only contain the characters ct-radius accepts: letters, digits and the symbols `!@$%&*-_+=?.`. The form names the allowed characters, and generated passwords use only them.

**Keep both places in sync:** the VLAN settings exist in ct-radius' `config.json` (`allowedVlans`, `vlansRequired`) and in the extension's settings (`allowedVlans`, `vlanRequired`). They must match. If they don't, the form can create a guest that ct-radius rejects; the refresh warnings above tell you when this happens.
