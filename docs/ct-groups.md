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
    "pathToCacheFile": "/ct-radius/groups-cache.sqlite",
    "cacheTimeout": 60,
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

-  **pathToCacheFile**: Path to the SQLite file used for caching ChurchTools user and group data. Caching reduces backend load and speeds up authentication, especially during peak times (e.g., Sunday morning). For the container environment, this variable doesn't need to be changed.

-  **cacheTimeout**: How long cached entries remain valid before ct-groups refreshes them from ChurchTools.

### Credentials Section

-  **credentials.usernameFieldName**: The ChurchTools person field that stores the username used for authentication. Most ChurchTools installations use `cmsUserId`. As such, you can leave this unchanged.

-  **credentials.pathToPrivateDecryptionKey**: Path to the private key used to decrypt secondary passwords stored by the [ct-pass-store extension](https://github.com/lub90/ct-pass-store). For the container environment, this variable doesn't need to be changed.

-  **credentials.backendUrl**: `https://` URL of your ct-pass-store backend, e.g. `https://pass.example.org`. It must be exactly the `backendUrl` set in ct-pass-store's settings. A trailing slash is removed automatically; query, fragment and credentials in the URL are not allowed. Required.

-  **credentials.machineClientId**: The client id under which ct-radius is registered in ct-pass-store (3-40 characters: `a-z`, `0-9`, `-`). Optional, default `ct-radius`.

-  **credentials.pathToMachineClientKey**: Path to the machine client's encrypted private key (`.pem`), created with the `keygen` command (see the [setup](./setup.md)). For the container environment, this variable doesn't need to be changed. Required.

Two passphrases are read from environment variables (`var.env`) and must **not** be written into `config.json`:

- `CT_GROUPS_PRIVATE_DECRYPTION_KEY_PWD`: passphrase of the decryption key.
- `CT_GROUPS_MACHINE_CLIENT_KEY_PWD`: passphrase of the machine client key.

### Errors

ct-radius asks the ct-pass-store backend for the encrypted password of the user (`GET /v1/entries/<id>`, signed with the machine client key).

- **`entry-not-found`**: the user has not set a secondary password. The login is rejected.
- **`person-not-found`**: the backend does not know the person. The login is rejected.
- **Any other error** (other problem types, e.g. an invalid token or missing permission, a wrong URL, a server error, a timeout after 3 seconds, an unreadable answer): the login is rejected as well, and the error is written to the log with the HTTP status, problem type, title and detail. The token and passwords are never logged.

An unclear answer is never treated as "no password" silently; check the log if all logins fail. Typical causes are a `backendUrl` that differs from the one in ct-pass-store, clocks out of sync, or a client that is not registered or lacks `entries:read`.

### Answer cache in FreeRADIUS

ct-radius runs once per login. To make handovers between access points fast, FreeRADIUS keeps the answer (the cleartext password and the VLAN attributes) in memory for **15 minutes** per username. ct-radius itself caches no passwords (no file or database). Consequences:

- A person removed from the WiFi groups or from ChurchTools, or a guest past their end date, can still connect for about 15 minutes after their last successful login (plus ct-radius' own group cache, `cacheTimeout`, default 60 s).
- After a password change (e.g. after a leak or an admin reset) the old password keeps working for up to 15 minutes, unless someone logs in with the new one. Restart the container (FreeRADIUS) to drop all cached answers immediately.
- A wrong password clears that user's cache entry and costs one ct-radius run. Anyone who knows a username can force such runs (each reject still waits for the `reject_delay`).
- The cache is empty after a restart of FreeRADIUS (the container).
- The cleartext password stays in FreeRADIUS' memory for up to 15 minutes (FreeRADIUS already holds it during each login).
- If a user changed their password while cached, the first login with the new password fails the cached check, the entry is cleared and ct-radius is run again, so the new password works right away.

### VLAN Mapping Section

The `vlanMapping` block defines how VLANs are assigned based on ChurchTools groups. This whole section as well as each variable within this section is optional. As such, you can also use the module without VLANs.

-  **vlanMapping.defaultVlan**: The fallback VLAN id used when no assignment rule matches.

-  **vlanMapping.assignments**: Priority‑based VLAN assignments. Users are placed into the **first matching** group’s VLAN unless they explicitly request another VLAN.

-  **vlanMapping.assignmentsIfRequested**: VLANs that users may join **only if they explicitly request them**, e.g.: through `username#110`. This allows flexible, on‑demand VLAN switching for users with special roles.


