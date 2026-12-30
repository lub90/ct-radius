# ct-groups module

The `ct-groups` module integrates ct-radius with ChurchTools group management. It determines **who is allowed to authenticate**, **which VLAN a user should be placed into** (optional), and **how ct-radius retrieves and decrypts user credentials**.   All logic is based on ChurchTools group membership, making network access fully aligned with your church’s organizational structure.

Below is a complete example configuration for the `ct-groups` module:

```json
{
  // Base config of ct-radius including module definition
  ...
  // ct-groups definition starts here
  "ct-groups": {
    "wifiAccessGroups": [
      194
    ],
    "includeAssignmentGroupsInAccessGroups": true,
    "pathToCacheFile": "/ct-radius/cache/groups-cache.sqlite",
    "maxSnapshotAgeSeconds": 3600,
    "rejectAfterSnapshotAgeSeconds": 86400,
    "credentials": {
      "usernameFieldName": "cmsUserId",
      "pathToPrivateDecryptionKey": "/ct-radius/decryption.pem",
      "backendUrl": "https://pass.example.org",
      "machineClientId": "ct-radius",
      "pathToMachineClientKey": "/ct-radius/machine-client.pem"
    },
    "vlanMapping": {
      "defaultVlan": 30,
      "assignments": [
        {
          "group": 71,
          "vlan": 20
        },
        {
          "group": 132,
          "vlan": 20
        }
      ],
      "assignmentsIfRequested": [
        {
          "group": 231,
          "vlan": 110
        },
        {
          "group": 77,
          "vlan": 120
        }
      ]
    }
  }
}
```

## Configuration Reference

-  **wifiAccessGroups**: A list of ChurchTools group IDs whose members are allowed to authenticate. Only users in these groups (or optionally assignment groups, see below) may log in.

-  **includeAssignmentGroupsInAccessGroups**: If enabled, all groups used in VLAN assignments (`assignments` and `assignmentsIfRequested` variables) are automatically treated as WiFi access groups. This ensures that anyone who is assigned to a VLAN group is also allowed to authenticate, even if they are not explicitly listed in `wifiAccessGroups`.

-  **pathToCacheFile**: Path to the SQLite file that holds the snapshot of ChurchTools usernames and group assignments. The `refresh` job writes it and logins read it (see [How the data is loaded](#how-the-data-is-loaded)). For the container environment it lives on the shared volume under `/ct-radius/cache/` and doesn't need to be changed. **It must point there**, otherwise the refresh service and FreeRADIUS use different files (see the [upgrade steps](./setup.md#upgrading-from-an-earlier-version)).

-  **maxSnapshotAgeSeconds**: A snapshot older than this triggers a reload on the next login. Optional, default `3600` (60 minutes).

-  **rejectAfterSnapshotAgeSeconds**: The oldest list a login may still use. If the list is older and can't be refreshed, the login is rejected and an `error` names the age and the limit. Optional, default `86400` (24 hours), or `maxSnapshotAgeSeconds` if you set that higher. Must not be below `maxSnapshotAgeSeconds`.

-  **cacheTimeout**, **unknownNameSeconds** (removed after v1.1.0): No longer used. Up to v1.1.0 they were accepted with a warning; since then ct-radius refuses a config that still has them (`- cacheTimeout: removed after v1.1.0 (no longer used); delete it from config.json`). Delete them.

## How long changes take

Changes in ChurchTools reach the WiFi with these delays. They count for the next login; a device that is already connected logs in again when its session ends, after 4 hours by default (`sessionTimeoutSeconds`, see [Session length](./setup.md#session-length)):

| Change | Takes effect |
| --- | --- |
| Password set for the first time | immediately |
| Password changed, new one used | immediately (FreeRADIUS' retry path, see [Answer cache in FreeRADIUS](#answer-cache-in-freeradius)) |
| Old password after a change | up to 15 min, unless the new one is used first |
| New person in ChurchTools / new guest | up to 15 min (refresh job), or at once with `sudo ./refresh-now.sh` (see [How the data is loaded](#how-the-data-is-loaded)) |
| Username changed in ChurchTools | up to 15 min for the new name (refresh job, or `refresh-now.sh`); the old name works for up to ~30 min (refresh job 15 + FreeRADIUS 15) |
| Removed from a WiFi or VLAN group | up to ~30 min (refresh job 15 + FreeRADIUS 15) |
| Person deleted or archived | up to ~25 min (backend check 10 + FreeRADIUS 15) |
| Added to a WiFi group | up to 15 min (refresh job, or `refresh-now.sh`) |
| VLAN changed by joining or leaving a VLAN group | up to ~30 min (refresh job 15 + FreeRADIUS 15) |
| Any change in `config.json` | after `sudo docker compose restart` in the container's folder (see below); changed groups are loaded by the refresh service at its start, or by the next login |
| Guest changed or deleted | see [ct-guests](./ct-guests.md#how-long-changes-take) |
| ChurchTools unreachable | logins go on with the old list for up to 24 hours (`rejectAfterSnapshotAgeSeconds`), then they are rejected |
| A configured group deleted in ChurchTools | its members lose access after up to ~30 min (refresh job 15 + FreeRADIUS 15); an `error` naming the group ID is logged |

So with the default a person removed in ChurchTools is off the WiFi after about 4.5 hours (15 minutes refresh, 15 minutes answer cache, 4 hours session), if the refresh job runs and the access point follows `Session-Timeout`. To cut someone off at once, follow [Lock someone out at once](./setup.md#lock-someone-out-at-once).

**Restart the containers after a change in `config.json`** (`sudo docker compose restart` in the container's folder). The file is mounted into the containers as a single file: many editors save by writing a new file under the old name, and the containers then keep reading the old one. The restart also drops FreeRADIUS' cached answers.

## How the data is loaded

- A `refresh` job (the compose service `ct-radius-refresh`) reloads the usernames, the group assignments of the configured groups and the guest list **every 15 minutes**. Logins read this list, so a login of a known name makes **no ChurchTools call**.
- **A login never loads ChurchTools for a name that is not in the list.** The name counts as not found (the next module, e.g. ct-guests, may still know it), so typos, guests and random names cost no ChurchTools call. Reason: anyone in reach of your WiFi can send any username, and loading the full list for each new one would let them flood ChurchTools with requests. New people, guests and changed usernames therefore arrive with the next refresh job, within 15 minutes. **To load them at once**, run `sudo ./refresh-now.sh` in the container's folder (it runs the refresh job's command in `ct-radius-refresh` and prints the result).
- **Faulty entries:** a faulty group-member entry (without a usable person ID or member status) is skipped and logged as an `error` naming the group ID and the position of the entry. The refresh fails (the old list is kept) only when a group's list has entries but none of them is usable.
- **Old list and outages:** if the list is older than `maxSnapshotAgeSeconds` (60 minutes), the next login tries a reload. If that fails (e.g. ChurchTools is unreachable), the old list is kept, so WiFi keeps working, and an `error` naming the age of the list is logged on every such login. People removed during the outage keep access until a refresh succeeds or the list reaches its maximum age.
- **Maximum age:** once the list is older than `rejectAfterSnapshotAgeSeconds` (24 hours) and can't be refreshed, logins are rejected (`... is 25 h old, more than the allowed 24 h ...`). With `ct-groups` listed before `ct-guests` in `modules`, a member list that is too old stops guests as well: without it ct-radius can't tell whether a name belongs to a member. FreeRADIUS' answer cache can still let someone in for up to 15 minutes. Keep `ct-groups` before `ct-guests`: the other way round, a guest list that is too old would stop all members. A list dated more than 5 minutes in the future (the host's clock was wrong) is treated the same way: reloaded at the next login, refused if that fails, and reported by the healthcheck. The healthcheck reports a list older than 45 minutes, so you have most of a day to act; for longer planned outages raise the limit.
- **Limits of a login's reload:** a reload started by a login must finish within 6 seconds (each ChurchTools request within 5 seconds), because FreeRADIUS stops ct-radius after 10 seconds. A reload that fails or takes longer counts as failed: for the next 5 minutes logins don't start another reload and use the list they have (a list older than 60 minutes still logs the `error` with its age). The refresh job ignores this pause and waits up to 30 seconds per request. Changing `wifiAccessGroups`, `vlanMapping` or `usernameFieldName` makes the next login reload the list.
- Usernames are compared trimmed and in lower case.
- Only the configured groups (`wifiAccessGroups` and the groups in `vlanMapping`) are read, and only their active members.

The ct-radius ChurchTools account must be able to read the configured groups and their members (see [Create API user in ChurchTools](./setup.md#create-api-user-in-churchtools)); otherwise the refresh fails.

### Credentials Section

-  **credentials.usernameFieldName**: The ChurchTools person field that stores the username used for authentication. Most ChurchTools installations use `cmsUserId`. As such, you can leave this unchanged.

-  **credentials.pathToPrivateDecryptionKey**: Path to the private key used to decrypt secondary passwords stored by the [ct-pass-store extension](https://github.com/wirsindcgks/ct-pass-store). For the container environment, this variable doesn't need to be changed.

-  **credentials.backendUrl**: `https://` URL of your ct-pass-store backend, e.g. `https://pass.example.org`. It must be exactly the `backendUrl` set in ct-pass-store's settings. A trailing slash is removed automatically; query, fragment and credentials in the URL are not allowed. Required.

-  **credentials.machineClientId**: The client id under which ct-radius is registered in ct-pass-store (3-40 characters: `a-z`, `0-9`, `-`). Optional, default `ct-radius`.

-  **credentials.pathToMachineClientKey**: Path to the machine client's encrypted private key (`.pem`), created with the `keygen` command (see the [setup](./setup.md)). For the container environment, this variable doesn't need to be changed. Required.

Two passphrases are read from environment variables (`.env`) and must **not** be written into `config.json`. Only member logins need them (in `ct-radius-server`); the refresh service runs without them. If one is missing, member logins are rejected with `ct-groups: <variable> must be set for member logins` in the log, while guests can still log in:

- `CT_GROUPS_PRIVATE_DECRYPTION_KEY_PWD`: passphrase of the decryption key.
- `CT_GROUPS_MACHINE_CLIENT_KEY_PWD`: passphrase of the machine client key.

### Errors

**Missing or wrong passphrase.** Without `CT_GROUPS_PRIVATE_DECRYPTION_KEY_PWD` or `CT_GROUPS_MACHINE_CLIENT_KEY_PWD`, or with a key that does not load, ct-radius still starts and guests can still log in, but every member login is rejected with an error line in `authorize.log` that names the cause (never the value). The start check of `ct-radius-server` reports it once at start in the container log (`sudo docker compose logs ct-radius-server`, line `ct-radius check failed: ...`; see `docs/setup.md`, "Start your Docker container").

ct-radius asks the ct-pass-store backend for the encrypted password of the user (`GET /v1/entries/<id>`, signed with the machine client key).

- **`entry-not-found`**: the user has not set a secondary password. The login is rejected.
- **`person-not-found`**: the backend does not know the person. The login is rejected.
- **Any other error** (other problem types, e.g. an invalid token or missing permission, a wrong URL, a server error, a timeout after 3 seconds, an unreadable answer): the login is rejected as well, and the error is written to the log with the HTTP status, problem type, title and detail. The token and passwords are never logged.

An unclear answer is never treated as "no password" silently; check the log if all logins fail. Typical causes are a `backendUrl` that differs from the one in ct-pass-store, clocks out of sync, or a client that is not registered or lacks `entries:read`.

### Answer cache in FreeRADIUS

ct-radius runs once per login. To make handovers between access points fast, FreeRADIUS keeps the answer (the cleartext password, the VLAN attributes and the session limits) in memory for **15 minutes** per username, for a guest at most until the end date. ct-radius itself caches no passwords (no file or database). Consequences:

- A person removed from the WiFi groups or from ChurchTools can still connect for some time after their last successful login (plus the delay of the refresh job, see [How long changes take](#how-long-changes-take)).
- After a password change (e.g. after a leak or an admin reset) the old password keeps working for a while (see [How long changes take](#how-long-changes-take)), unless someone logs in with the new one. Restart `ct-radius-server` to drop all cached answers immediately; `refresh-now.sh` doesn't.
- A wrong password clears that user's cache entry and costs one ct-radius run, up to the [limits of failed logins](./setup.md#limits-of-failed-logins).
- The cache is empty after a restart of FreeRADIUS (the container).
- The cleartext password stays in FreeRADIUS' memory for up to 15 minutes (FreeRADIUS already holds it during each login).
- If a user changed their password while cached, the first login with the new password fails the cached check, the entry is cleared and ct-radius is run again, so the new password works right away.

### VLAN Mapping Section

The `vlanMapping` block defines how VLANs are assigned based on ChurchTools groups. This whole section as well as each variable within this section is optional. As such, you can also use the module without VLANs.

-  **vlanMapping.defaultVlan**: The fallback VLAN id used when no assignment rule matches.

-  **vlanMapping.assignments**: Priority‑based VLAN assignments. Users are placed into the **first matching** group’s VLAN unless they explicitly request another VLAN.

-  **vlanMapping.assignmentsIfRequested**: VLANs that users may join **only if they explicitly request them**, e.g.: through `username#110`. This allows flexible, on‑demand VLAN switching for users with special roles.


