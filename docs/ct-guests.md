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

The guests are managed in the ChurchTools extension (version 1.0.0, folder `extension/`). The extension 1.0.0 is a **breaking release**: it needs the ct-radius server 1.1.0 (tag `v1.1.0`) and a one-time run of its setup wizard. Until the wizard has run, guest management in ChurchTools is down (WiFi logins keep working).

### Rollout order

1. **Update the ct-radius server to 1.1.0 first** (see the [upgrade checklist](./setup.md#upgrading-from-100-to-110)). Older servers don't know permanent guests (see [Permanent access](#permanent-access)).
2. **Install the extension 1.0.0** in ChurchTools: `cd extension && npm ci && npm run deploy` builds `extension/releases/ctradius-v<version>-<hash>.zip`; install it in ChurchTools like any extension package. The key stays `ctradius`, so an existing installation keeps its data and guests.
3. **Give the administrator who runs the wizard two rights** on the ctradius extension (see below), then open the extension. The administrator sees the setup wizard, everybody else the text "Die Erweiterung wird gerade eingerichtet."
4. **Run the wizard** (below).

### Who can do what

| Role | How you get it | May |
| --- | --- | --- |
| **Admins** | member of the admin group chosen in the wizard | everything: guests (also permanent access), settings, access page |
| **WLAN-Verwalter** (managers) | member of the managers group chosen in the wizard | create, edit, delete, print and share guests (also permanent access); read the settings; no settings pages, no access page |
| ct-radius API user | the ChurchTools person whose token the ct-radius server uses | read-only on the `settings` and `guests` data (and `view` on the module) |
| Operator | a ChurchTools **super admin** who has given themselves the module rights `view` and `create custom category` for ctradius | runs the wizard, "Gruppe ändern", "Reparieren" and "Recht entziehen" |

The role in the extension follows the person's ChurchTools rights, not the group membership as such: `edit custom data` on `settings` makes an admin, otherwise `create custom data` on `guests` makes a manager, otherwise the person sees "Du hast keinen Zugriff auf diese Erweiterung". Members of the groups are managed in ChurchTools; whoever controls the admin group's members decides who manages WiFi access.

### The setup wizard

The operator opens the extension and the wizard starts by itself (later: Einstellungen, then "Einrichtung"). Steps 2 to 5 save to ChurchTools at once and can be repeated; the settings of step 6 are saved at the end. Existing guests are never changed.

1. **Voraussetzungen**: you must be a ChurchTools super admin with the module rights `view` and `create custom category` for ctradius (grant them to yourself under Personen & Gruppen, your person, Berechtigungen, ct-radius).
2. **Kategorien**: creates the categories `settings`, `access` and `guests` if missing and gives you the operator rights on them (see below). Existing categories and values stay.
3. **Admin-Gruppe**: a new group (you become the first member) or an existing one. Groups that already hold `edit custom data` on `settings` (hand-granted rights of an earlier version) are offered.
4. **WLAN-Verwalter-Gruppe**: a new group or an existing one (offered: groups with `create custom data` on `guests`).
5. **ct-radius-API-Nutzer**: pick the person whose token the ct-radius server uses.
6. **Gäste & VLANs & Zettel**: the settings; with settings from an earlier version they are prefilled. With the example `config.json`, enter VLANs 40 and 50 here and turn "VLAN ist Pflicht" on: both places have to match (see [the extension form](#the-extension-form)).
7. **Fertig**: asks once per recipient (both groups and the API user), naming it with ID, member count and every right it gets. After you have confirmed all of them it grants the rights below (this step only grants, it never revokes), runs the rights check and writes the settings with the new schema last.

![Wizard, step 2](../extension/docs/images/setup-categories-desktop.png)

**Running it again** shows steps 3 to 5 with the stored groups and person already chosen; confirm or change them. Confirming changes nothing. Another group in step 3 or 4 does the same as "Gruppe ändern" on the access page: the wizard asks, then the new group gets the rights and the replaced one loses them, right in that step. Only on a first setup, while no settings are stored (or when the other role's group no longer exists) does a replaced group keep the rights it already has; the wizard then says so. An API user you replace keeps reading `settings` and `guests`, because the server may still use its token: switch the server to the new token, then click "Recht entziehen" on the access page. What then remains with that person, `view` and view category, shows no data; remove it in ChurchTools.

**Rights the wizard grants** (module `ctradius`; `settings`, `access`, `guests` are the three categories):

| Holder | Rights |
| --- | --- |
| Admins | `view`; view category and view data on all three categories; create, edit and delete data on `guests`; edit data on `settings`; `view group` on the managers group (for its member count) |
| WLAN-Verwalter | `view`; view category and view data on `settings` and `guests`; create, edit and delete data on `guests` |
| API user | `view`; view category and view data on `settings` and `guests` (it keeps the group rights from [Create API user](./setup.md#create-api-user-in-churchtools), which the wizard doesn't touch) |
| Operator (you) | view category, view data, create, edit and delete data on all three categories, granted to your own person. A super admin holds no module rights by default; the wizard needs them to read and write `settings` and `access`. |

### Migration from an earlier version

An installation with the old extension (settings without a `schema`, guests, no `access`) is adopted by the wizard: the guests stay untouched, the settings are prefilled in step 6 and rewritten with the new schema. Rights somebody granted by hand to a group are offered in steps 3 and 4. A value that can't be read (a legacy or invalid `settings`) is overwritten in place when the wizard saves.

### The access page

Einstellungen, then "Zugriff": both groups (name, member count, link to ChurchTools, "Gruppe ändern" for the operator), the API user and the **rights check**. For the operator the check compares the real rights with the table above and lists what is missing, unknown or additional (additional: someone else reads, creates, edits or deletes the data of a category, or edits or deletes the category itself; the operator's own rights aren't listed). Holders are found through the persons who have the right: a right on another group without members, or with only operators as members, isn't listed until someone else joins it. "Reparieren" only grants what is missing. Rights outside the table get their own button "Recht entziehen"; nothing is ever revoked automatically. A revoke removes one ID per call and is verified by reading back; anything else that vanished meanwhile is restored. "Gruppe ändern" moves the rights to another group and revokes those of the old group the same way, also the right to edit `access` that version 1.0.x granted. Its question names the new, the old and the other role's group with their IDs; if someone changed one of them meanwhile, it stops: usually before anything is changed, otherwise it says that the new group may hold rights already. Rights somebody granted the old group by hand for all categories stay; the page names them, and you revoke them in the rights check.

"Reparieren" asks per recipient first (name, ID, member count, rights), like the wizard's last step. If someone changed the groups or the API user meanwhile, nothing is granted.

**After updating from 1.0.x:** admins no longer need the right to edit `access`, and earlier versions granted it. Let the operator open this page once: the rights check lists it as `ctradius:edit custom data` on `access` for the admin group. First check that both groups and the API user are the right ones, then click "Recht entziehen". Do the same with `ctradius:view custom data` on `settings` or `guests` for anyone you don't expect there, e.g. a former API user.

![Access page](../extension/docs/images/access-desktop.png)

### Settings

Admins edit them under Einstellungen: Gäste (username prefix and length, password length, special characters), VLANs (allowed VLANs with names, default, "VLAN ist Pflicht"), Zettel & Teilen (network name and slip texts). A save refuses to overwrite a value somebody changed meanwhile. A VLAN list that is empty together with "VLAN ist Pflicht" is a configuration error that the settings refuse (see [VLAN rules and checks](#vlan-rules-and-checks)).

![Settings](../extension/docs/images/settings-desktop.png)

### Daily use

Guests are created in the list under "WLAN-Gäste"; the guest form offers permanent access, and a finished guest can be printed as a slip or shared as text.

![Guest list](../extension/docs/images/guests-list-desktop.png) ![Guest form](../extension/docs/images/guest-form-desktop.png)

### Known limitations

See the [extension's changelog](../extension/CHANGELOG.md#known-limitations).

Note: FreeRADIUS caches a successful answer per username for 15 minutes (see the answer cache in [ct-groups](ct-groups.md)). Together with the refresh job, a deleted guest or an old password can therefore still connect for up to about 30 minutes (see [How long changes take](#how-long-changes-take)). To lock a guest out sooner, follow [Lock someone out at once](setup.md#lock-someone-out-at-once).

## Usernames

ct-radius asks its modules in the order of `modules` in `config.json`, and `ct-groups` comes first. ct-groups knows the members of the configured groups (`wifiAccessGroups` and the groups in `vlanMapping`); a ChurchTools person in none of these groups is unknown to it, so the name reaches ct-guests. **A guest whose username equals the username of a member of a configured group can't log in**: that member's entry answers first, with the member's password. Keep the username prefix in the extension's settings (Einstellungen, Gäste) so that guest names never look like ChurchTools usernames, and don't create a guest under a member's username by hand. Usernames are compared trimmed and in lower case.

**Some usernames can never log in**: FreeRADIUS rejects a space, two dots in a row, a dot at the end and an `@` that isn't followed by a domain, without a line in `authorize.log`; `"` and `\` arrive changed; and `#` separates a requested VLAN (`vlanSeparator`; with another separator or `allowRequestedVlan: false` it would work, but the form refuses it everywhere). The extension's form refuses such names, and each refresh logs a `warning` for an existing guest that has one. Umlauts and all other characters work. If your `vlanSeparator` is another character, don't use that one either.

## How long changes take

The guest list is reloaded every 15 minutes by the refresh job; a login never loads it for a name it doesn't know, and a known guest is answered from the list (run `sudo ./refresh-now.sh` in the container's folder to load it at once, see [How the data is loaded](ct-groups.md#how-the-data-is-loaded)). Guest validity (`valid.from`/`valid.to`) is checked at every login. For guests this means:

| Change | Takes effect |
| --- | --- |
| New guest | up to 15 min (refresh job), or at once with `refresh-now.sh` |
| New password or username works | up to 15 min (refresh job), or at once with `refresh-now.sh` |
| Old password or username stops working | up to ~30 min (refresh job 15 + FreeRADIUS 15); the old password sooner if the new one is used first |
| Validity extended (later end, earlier start) | up to 15 min (refresh job), or at once with `refresh-now.sh` |
| Validity shortened (earlier end, later start) | up to ~30 min (refresh job 15 + FreeRADIUS 15) |
| VLAN changed | up to ~30 min (refresh job 15 + FreeRADIUS 15) |
| Guest deleted | up to ~30 min (refresh job 15 + FreeRADIUS 15) |

The 15 minutes of FreeRADIUS are its [answer cache](ct-groups.md#answer-cache-in-freeradius). **`refresh-now.sh` alone doesn't clear it**: only a restart of `ct-radius-server` does. If something must stop at once, follow [Lock someone out at once](setup.md#lock-someone-out-at-once).

The end date itself needs no waiting: the cached answer and the session of a guest end with it, if the access point follows `Session-Timeout` (see [Session length](setup.md#session-length)). A new end date, a deletion or a new password reaches a connected device when its session ends, after 4 hours by default. See the [full table](ct-groups.md#how-long-changes-take).

## Removing a WiFi manager

WiFi managers and admins can read the passwords of all guests and create guests. Whoever leaves the group no longer sees the guest list, but still knows what they noted or remember. So take the rights away first; as long as the person has them, they can read every new password, too:

1. Remove the person from the managers and the admins group in ChurchTools. Let the operator open the [access page](#the-access-page): the rights check lists rights the person holds in another way.
2. Go through the **permanent guests** in the guest list. Delete those nobody needs; give the others a new password and enter it on the device. A guest you don't recognise may be one the person created for themselves.
3. Do the same for guests that are still valid for a long time.
4. If it has to take effect at once, continue with step 2 of [Lock someone out at once](setup.md#lock-someone-out-at-once).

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
    "maxSnapshotAgeSeconds": 3600,
    "rejectAfterSnapshotAgeSeconds": 86400,
    "vlansRequired": true,
    "allowedVlans": [
      40,
      50
    ]
  }
}
```


### Configuration Reference

-  **cachePath**: Path to the SQLite file that holds the snapshot of the guest list retrieved from the ChurchTools extension. The `refresh` job writes it and logins read it, so authentication stays fast and keeps working if ChurchTools is temporarily slow or unavailable. For the Docker container it lives on the shared volume under `/ct-radius/cache/`; do not change it, and make sure an existing config uses this path (see the [upgrade steps](./setup.md#upgrading-from-an-earlier-version)).

-  **maxSnapshotAgeSeconds**: A guest list older than this triggers a reload on the next login; if the reload fails, the old list is kept and an `error` is logged. Optional, default `3600` (60 minutes).

-  **rejectAfterSnapshotAgeSeconds**: The oldest list a login may still use. If the list is older and can't be refreshed, the login is rejected and an `error` names the age and the limit. Optional, default `86400` (24 hours), or `maxSnapshotAgeSeconds` if you set that higher. Must not be below `maxSnapshotAgeSeconds`.

-  **cacheTimeout**, **unknownNameSeconds** (removed after v1.1.0): No longer used. Up to v1.1.0 they were accepted with a warning; since then ct-radius refuses a config that still has them (`- cacheTimeout: removed after v1.1.0 (no longer used); delete it from config.json`). Delete them.

-  **vlansRequired**: Determines whether every guest must have a VLAN assigned. If set to `true`: every guest needs a VLAN ID out of the list of `allowedVlans`; a guest without a VLAN is **rejected**. This is useful in environments where VLAN separation is mandatory for security. If set to `false`: VLAN assignment is optional. A guest may have a VLAN from the list of `allowedVlans` or none at all. Setting `true` together with an empty `allowedVlans` is a configuration error (see below).

-  **allowedVlans**: A list of VLAN IDs that guest users are permitted to use. **Any VLAN assigned to a guest must be included in this list**, otherwise the guest is rejected. This restricts guests to a safe subset of your network (e.g. only VLAN 40 and 50); members should not use the same VLANs. **An empty list means that no VLAN is allowed**: guests must then have no VLAN. It does not mean "no restriction". VLAN `0` is a valid VLAN and works like any other ID.

## VLAN rules and checks

- **Startup check:** if `vlansRequired` is `true` and `allowedVlans` is empty, ct-radius refuses the configuration with the message "vlansRequired is true but allowedVlans is empty: no guest could ever log in. Add VLANs to allowedVlans or set vlansRequired to false." The error stops all of ct-radius, not only the guest module, so member logins fail too until it is fixed.
- **Rejects:** a guest whose VLAN breaks a rule (no VLAN while `vlansRequired`, or a VLAN that is not in `allowedVlans`) gets a normal reject, like an expired guest. An `info` line in the log names the guest and the rule.
- **`null` means no VLAN:** a guest saved with `assignedVlan: null` is treated like a guest without a VLAN.
- **Warnings at refresh:** whenever the guest list is loaded, ct-radius logs a `warning` for each guest it would reject because of the VLAN rules (e.g. `Guest 'guest-anna' has VLAN 50, which is not in allowedVlans: this guest will be denied`). Expired guests are not warned about. A guest whose password contains characters ct-radius does not accept, or is longer than 256 characters, also gets a warning (naming the guest, never the password), since that guest could not log in.
- **Guests without a VLAN:** with `vlansRequired: false`, each load of the guest list logs one `info` line naming the unexpired guests without a VLAN (`2 guests without a VLAN (vlansRequired is false): guest-anna, guest-ben`).
- **Faulty records:** a guest record that is invalid is skipped and logged as an `error` (naming the username, or the value ID if there is none); the other guests still load. The refresh fails (the old list is kept) only if the answer is not a list, or if the list has entries but none of them is usable. An empty list is valid. When none of the entries is usable, guests whose record no longer exists in ChurchTools are still removed from the old list (`removed 2 entries that no longer exist from the old list`).

## The extension form

The guest form in the ChurchTools extension follows the extension's own VLAN settings (`allowedVlans` and `vlanRequired`):

- The VLAN field is shown when its `allowedVlans` list is not empty or the guest already has a VLAN, and is required only when `vlanRequired` is on. A guest without a VLAN is saved without `assignedVlan`.
- The password may only contain the characters ct-radius accepts: letters, digits and the symbols `!@$%&*-_+=?.`. The form names the allowed characters, and generated passwords use only them.

- If somebody else changed or deleted the guest while the form was open, nothing is saved; the form says so and offers to reload the guest.
- A username another guest has is refused, also when both are saved at the same moment (upper and lower case count as the same, expired and faulty records too). ct-radius ignores every guest whose username exists more than once, so the guest list marks existing duplicates: rename or delete one of them.

**Keep both places in sync:** the VLAN settings exist in ct-radius' `config.json` (`allowedVlans`, `vlansRequired`) and in the extension's settings (`allowedVlans`, `vlanRequired`). They must match. If they don't, the form can create a guest that ct-radius rejects; the refresh warnings above tell you when this happens.

| `vlansRequired` (server) | `vlanRequired` (extension) | Result for a guest without a VLAN |
| --- | --- | --- |
| `true` | on | the form doesn't save it; an older one is rejected, and the refresh warns about it |
| `true` | off | the form saves it, but ct-radius rejects it, and the refresh warns about it: turn `vlanRequired` on |
| `false` | on | the form doesn't save it; an older one can log in without a VLAN, and the refresh names it |
| `false` | off | it can log in without a VLAN, and the refresh names it |

In every combination a guest's VLAN must be in the server's `allowedVlans`. A guest that logs in without a VLAN lands in whatever network the access point uses by default. Unless that network is meant for guests, use the first row: both settings on, and only VLANs that members don't use.
