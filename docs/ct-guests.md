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

-  **vlansRequired**: Determines whether every guest must have a VLAN assigned. If set to `true`: The ChurchTools extension will require you to assign every guest a VLAN ID out of the list of `allowedVlans`. Any guest without an assigned VLAN will **fail authentication**. This is useful in environments where VLAN separation is mandatory for security. If set to `false`: VLAN assignment is optional. Guest users may be assigned to a VLAN from the list of `allowedVlans` or not at all.

-  **allowedVlans**: A list of VLAN IDs that guest users are permitted to use. If non‑empty, **any VLAN assigned to a guest must be included in this list**, otherwise authentication fails. This allows you to restrict guest users to a safe subset of your network (e.g., only VLAN 30 and 40).

