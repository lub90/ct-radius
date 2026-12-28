# ct-radius extension: ct-pass-store look, role groups, setup wizard (Design)

> **Superseded in part:** the rights table and the re-run of the wizard (`2026-12-25-wizard-rights-design.md`) and saving
> guests (`2026-12-25-guest-saving-design.md`).

> Status: for approval, 2026-11-21 (builder check done). Branch `feature/frontend-rework` (from `feature/backend-cleanup`).
> Mockups: `.superpowers/brainstorm/58011-1794811438/content/` (`pages-v1.html`, `print-v1.html`, `pages-v2.html`),
> local only (not committed).

## 1. Intent

The ct-radius ChurchTools extension (`extension/`, module key `ctradius`) manages WiFi guests. Today it is a Vuetify
app with English texts, four pages (list, create, edit, delete), no rights model and no setup: who may read or write
guests depends only on rights someone granted by hand in ChurchTools, and the `settings` value is written by hand.

The owner wants three things:

1. **The same look as ct-pass-store**, from the shared design system `ct-extension-utils`.
2. **Role groups**: an admin group (everything) and a second group that may only manage WiFi guests.
3. **A setup wizard** like ct-pass-store's, which creates the categories and groups and grants the rights.

ct-pass-store already moved its UI to `ct-extension-utils` v0.1.0 and its ChurchTools/KV layer to `ct-utils` v0.1.0
(ct-pass-store commits `79e2808`, `0d3eb54`); its spec E2 named ct-radius as the second user. ct-radius is that
second user now.

## 2. Goals, non-goals, anti-goals

**Goals**

- Every page of the extension built from `ct-extension-utils` components and its theme; no Vuetify, Roboto or
  `@mdi/font` left.
- ChurchTools and KV access only through `ct-utils` (replaces the subtree copies `extension/src/ct-utils/` and
  `extension/src/ct-extension-utils/` and the generated `extension/src/utils/ct-types.d.ts`).
- Two roles from ChurchTools groups, granted exactly by a rights table; a rights check that compares reality with it.
- A setup wizard for the ChurchTools administrator; it also adopts an existing installation without losing guests or
  settings.
- Admin settings pages in the extension (no more hand-written `settings` value).
- New guest features: permanent access (no end date), share as text, printable slip with info text, note hidden by
  default.
- German and English, informal "du", texts per project.

**Non-goals**

- The ct-radius server's own copy of `ct-utils` in `typescript/` (stays; separate later work).
- WiFi access groups (`wifiAccessGroups`, `vlanMapping`) and anything in ct-radius' `config.json` except what §7 says.
- Changes to ct-pass-store.
- A backup/restore page.

**Anti-goals** (would be a failure even if it works)

- Losing or rewriting existing guests or settings during setup or migration.
- A UI that hides a page for a role, while ChurchTools still lets that role do it (or the reverse) without the rights
  check noticing.
- Breaking a running ct-radius server: the server reads `settings.usernamePrefix` and the `guests` values today and
  must keep working with what the new extension writes (see §7 for the one change that needs a server update first).
  (Guest *management* in the extension may be down until the operator has run the wizard, §8.5; WiFi logins are not
  affected.)
- ct-radius-specific code or names inside `ct-extension-utils` or `ct-utils`.

## 3. Constraints

- `ct-extension-utils` and `ct-utils` are consumed as npm dependencies pinned to an exact tag
  (`github:lub90/ct-extension-utils#v0.1.0`, `github:lub90/ct-utils#v0.1.0`), with the Vite/Vitest settings their
  READMEs require (`optimizeDeps.exclude`, `server.deps.inline`). The app root carries the class `ceu`.
- If a needed component or ChurchTools call is missing from a library, it is added **there** (generic, no consumer
  names), released as a new tag, and ct-radius bumps its pin. Not patched locally.
- Testing (owner's rule): mocked by default (the fake ChurchTools from `ct-utils/fake`); a contract run against the
  "jeremia" instance is allowed; nothing else live.
- The extension has no backend of its own. ChurchTools enforces the rights; the extension's role logic only decides
  what it shows.

## 4. Approaches (decided)

| | Approach | Trade-off |
|---|---|---|
| A | Copy ct-pass-store's `src/ui`, ChurchTools and store code into ct-radius | Fast, no risk to ct-pass-store, but two copies drift apart |
| **B (chosen)** | Use the shared libraries `ct-extension-utils` and `ct-utils` | One source; needed ct-pass-store's move first, which is now done |
| C | Publish as versioned npm packages | Became the delivery form of B: the libraries are installed from Git tags |

**Owner's decision:** B. UI building blocks from `ct-extension-utils`, ChurchTools/KV from `ct-utils`. **Language
files stay per project.** Copied from ct-pass-store and adapted (not shared): the wizard engine (`src/setup/`), the
role/app state (`src/app/app-state.ts`), the settings form helpers (`SettingsFormPage`, `useSettingsForm`), the i18n
wiring and the test setup (ESLint, vue-tsc, Vitest, Playwright screenshots).

## 5. Roles and rights

| Role | How you get it | May |
|---|---|---|
| **Admins** | member of the admin group (`access.groups.admins`) | everything in the extension: guests, permanent access, settings, access page |
| **WiFi managers** ("WLAN-Verwalter") | member of the managers group (`access.groups.guestManagers`) | create, edit, delete, print, share guests, including permanent access; read settings; **no** settings or access pages |
| ct-radius API user | the existing ChurchTools person whose token the ct-radius server uses | read `settings` and `guests` |
| Operator | ChurchTools administrator (module `view` + `create custom category`, as in ct-pass-store W3) | run the wizard (first setup, migration, group change, repair) |

Owner's decisions: two groups; normal admins and WiFi managers may both create permanent access; the managers group
is new and the wizard creates it (or uses an existing one).

**Rights table** (designer's proposal, as data like ct-pass-store's `src/setup/rights.ts`; module `ctradius`;
categories `settings`, `access`, `guests`):

| Holder | Rights |
|---|---|
| admins | `view`; `view custom category` + `view custom data` on all three; `create/edit/delete custom data` on `guests`; `edit custom data` on `settings` and `access`; `churchgroup:view group` on the managers group (for its member count on the access page) |
| guestManagers | `view`; `view custom category` + `view custom data` on `settings` and `guests`; `create/edit/delete custom data` on `guests` |
| apiUser (person) | `view` (row R0); `view custom category` + `view custom data` on `settings` and `guests` (it keeps its existing group-read rights from `docs/setup.md`, which the wizard doesn't touch) |
| operator | all custom-category/custom-data rights on all three (listed so the check doesn't report them; the wizard grants them to the operator, see the note below) |

*Amended during implementation (R5, R12):* the API user also gets module `view` (row R0). The wizard **does** grant
the operator (the ChurchTools admin running it) O1 plus `view custom category` on all categories, to their own person
(`save` only), as ct-pass-store does: a super admin holds no module rights by default, and the wizard needs them to read
and write `settings` and `access`.

**Role in the UI** (designer's call): derived from the user's ChurchTools global permissions on the module, not from
group membership: `edit custom data` on `settings` → admin; else `create custom data` on `guests` → manager; else
"no access" page naming whom to ask. This way the UI shows exactly what ChurchTools allows, and a hand-granted right
works too; the rights check (§8.4) is what reports drift from the table.

## 6. Data in ChurchTools

Categories of module `ctradius`:

- **`settings`** (exists today): keeps every current field unchanged (`allowedVlans`, `defaultVlan`, `vlanRequired`,
  `passwordLength`, `usernameLength`, `usernamePrefix`, `guestSSID`, `specialChars`) and gains
  `schema` (present = written by the new extension; the set-up marker, §8.5), `revision` (as in ct-pass-store, for
  conflict detection) and
  `slip: { heading?, subline?, infoText? }` (all strings; `infoText` multi-line). Missing slip texts fall back to
  default texts from the language file; empty `infoText` → no info box.
- **`access`** (new): `{ schema, revision, groups: { admins: { groupId }, guestManagers: { groupId } }, apiUser:
  { personId } }`. Read only by admins (and the operator).
- **`guests`** (exists today): one value per guest, unchanged shape except `valid.to`, which may now be `null`
  (= permanent access, §7). New guests with a fixed end keep writing an ISO string.

## 7. Permanent access (needs a server change first)

- `GuestUserSchema` (`typescript/src/core/modules/ct-guests/GuestUser.ts`): `valid.to` accepts `null` (= no end),
  checked **before** coercion (today `z.coerce.date()` turns `null` into 1970-01-01). Missing is still invalid, so a
  broken record isn't silently permanent.
- `CtGuestsModule.isWithinValidityPeriod`, `loadGuestsSnapshot` (`valid.to < now` filter) and
  `warnAboutVlanRules` (calls `valid.to.getTime()`) treat `null` as "no end". Tests for all three.
- Server version goes from 1.0.0 to **1.1.0** (`typescript/package.json`).
- `docs/ct-guests.md`: document permanent access and its risk.
- **Rollout order:** the ct-radius server 1.1.0 must run before any permanent guest exists. An older server reads
  `null` as 1970-01-01, i.e. as long expired, and rejects the device **without any log entry**; nothing else breaks.
  The permanent-access checkbox shows the hint "Braucht den ct-radius-Server ab Version 1.1.0"; `docs/ct-guests.md`
  and the release notes say the same.

## 8. Pages

Frame as ct-pass-store: sidebar on desktop (dropdown on phones), page header with icon, cards. Navigation:
"WLAN-Gäste", "Einstellungen" (admins only), "Über". Mockups `pages-v1.html` / `pages-v2.html` show the approved look.

### 8.1 Guest list (admins, managers)

- Filter: Gültig (default) · Jetzt aktiv · Abgelaufen · Dauerzugänge · Alle. Permanent guests count as "gültig" and
  (once started) "jetzt aktiv".
- One card per guest: username, status pill, second line with VLAN name and the note. Buttons: Drucken, Teilen,
  Bearbeiten, Löschen (with `ConfirmDialog`; the separate delete page goes away).
- Status pill (owner's decision: always show the end; year only when it is not the current year):
  "Aktiv bis 18.11., 22:00" · "Aktiv bis 31.03.2027, 23:59" · "Ab 20.12., 09:00 · bis 05.01.2027, 17:00" ·
  "Abgelaufen am 10.11.2025, 18:00" · permanent: orange pill "Dauerzugang · seit 01.03.2025".
- Footer note that a deleted guest may connect for up to 30 minutes (from `docs/ct-guests.md`).

### 8.2 Create / edit guest

- Fields: valid from, valid to, checkbox **"Dauerzugang ohne Enddatum"**, VLAN (rules from `guestRules.ts`
  unchanged), note. Username and password are generated as today (`guestRules.ts` keeps its rules).
- Checking "Dauerzugang" disables "valid to" ("kein Ende") and shows a warning banner: a permanent access never
  expires, stays valid until someone deletes it, even when the device is gone or the password was passed on; only for
  devices that belong to no ChurchTools person. Inside the banner a second checkbox "Ich habe das verstanden und
  kümmere mich darum, den Zugang zu löschen, wenn er nicht mehr gebraucht wird." Saving is disabled until it is
  checked. **The note is required for permanent access** (designer's call: you must know later what the device is).
- Editing an existing permanent guest shows the banner but not the confirm checkbox again; turning a fixed guest into
  a permanent one asks for it.
- After creating: a result page with the credentials and the buttons "Zettel drucken", "Teilen", "Text kopieren".

### 8.3 Print and share

- **Slip** (A4, `print-v1.html` / `pages-v2.html`): heading (`slip.heading`, default "WLAN-Zugang für Gäste"),
  subline (`slip.subline`), boxes for SSID, username, password in large monospace, validity line ("bis …" or
  "unbegrenzt"), info box with `slip.infoText` if set. **No VLAN, no QR code** (iPhones can't read WPA2-Enterprise
  WiFi QR codes).
- **Note hidden by default** (owner's decision): a checkbox "Notiz mitdrucken / mitschicken", off by default, next to
  the print/share buttons; it applies to slip and shared text.
- Printing without a popup window (the browser's print dialog for the slip; mechanism is the builder's choice).
- **Share** (owner's decision): `navigator.share({ text })` opens the device's share menu (WhatsApp, Signal, mail …).
  Where the browser has no share menu, the button copies the text and says so. **No "open in WhatsApp" link.**
- Shared text: heading, subline, blank line, "Netzwerk / Benutzername / Passwort / Gültig" lines, blank line,
  `infoText` (and the note if checked). WhatsApp bold (`*…*`) only for the heading.

### 8.4 Settings (admins only)

Overview with cards leading to:

- **Gäste**: `usernamePrefix`, `usernameLength`, `passwordLength`, `specialChars`.
- **VLANs**: `allowedVlans` (id + name list), `defaultVlan`, `vlanRequired`, with the reminder that ct-radius'
  `config.json` must match (as `docs/ct-guests.md` says).
- **Zettel & Teilen**: `guestSSID`, `slip.heading`, `slip.subline`, `slip.infoText` (multi-line).
- **Zugriff**: two group cards (Admins, WLAN-Verwalter) with group name, member count, "Mitglieder verwaltest du in
  ChurchTools", "In ChurchTools öffnen ↗", "Gruppe ändern" (operator only; same flow as ct-pass-store 16.5); the
  ct-radius API user; the rights check with its result and a "Reparieren" action for the operator. Warning banner:
  whoever controls the admin group's members decides who manages WiFi access.
- **Einrichtung**: run the wizard again (operator).

Saving uses `revision` to refuse overwriting a newer value (as ct-pass-store).

*Amended during implementation (R3):* saving with no expected revision (the wizard, a first save) overwrites a legacy or
invalid value in place. An empty VLAN list together with "VLAN ist Pflicht" is a configuration error that the settings
refuse.

### 8.5 Setup wizard

**Owner's decision: this is a breaking release.** Until the wizard has run, the extension shows the wizard to the
operator and a waiting text to everyone else (guest management is down meanwhile; WiFi logins keep working). Migrating
an existing installation must be possible and lossless. Each step saves to ChurchTools at
once and can be repeated (retry on the short-lived 403 after a new right, as ct-pass-store `withRightsRetry`). Steps:

1. **Voraussetzungen**: operator rights.
2. **Kategorien**: create `settings`, `access`, `guests` if missing; existing ones and their values are kept.
3. **Admin-Gruppe**: new (operator becomes first member) or existing.
4. **WLAN-Verwalter-Gruppe**: new or existing.
5. **ct-radius-API-Nutzer**: pick the person (`PersonPicker`) whose token the ct-radius server uses.
6. **Gäste & VLANs & Zettel**: initial settings; with an existing `settings` value, prefilled from it.
7. **Fertig**: grant the rights table (`save` only), run the rights check, write `settings` with `schema` last.
   (`access` is written as soon as both groups exist, after step 4, and gets `apiUser` after step 5.)

"Set up" = `settings` carries the new `schema` and validates. The wizard writes `access` first and `settings` (with
`schema`) last, so everyone who can read `settings` (admins, managers, API user) can tell, and nobody but admins needs
to read `access`. An installation with an old `settings` (no `schema`) and `guests` (every installation today) goes to
the wizard, which adopts both: guests untouched, settings prefilled in step 6 and rewritten with `schema`.

### 8.6 Rights granted by hand (owner's decision)

Existing installations work through ctradius rights someone granted by hand.

- Wizard steps 3 and 4 list the groups that already hold `edit custom data` on `settings` (admins) or
  `create custom data` on `guests` (managers) and offer them as the existing group to use.
- "Reparieren" (operator, access page) **only grants** missing rights from the table.
- The rights check lists rights outside the table (holder, right, category), each with its own button
  "Recht entziehen". Nothing is ever revoked automatically, neither by the wizard nor by repair.

*Amended during implementation (R8, R11):* a revoke ("Recht entziehen", and the old group's rights in "Gruppe ändern")
removes one ID per call and verifies by read-back, restoring anything else that vanished.

## 9. Testing

- Unit and component tests with Vitest against `ct-utils/fake`; the libraries' guards (`ct-extension-utils/guards`)
  run against ct-radius' sources.
- Playwright screenshots of the pages (desktop and phone), as ct-pass-store `docs:screenshots`.
- Contract run against jeremia for the wizard's ChurchTools calls (allowed; module may be reinstalled by the run).
- Server: tests for `valid.to = null` in `GuestUser`, `CtGuestsModule`, `loadGuestsSnapshot`.
- `npm run check` (lint, typecheck, tests, build) as in ct-pass-store.

## 10. Left to the builder

- File layout inside `extension/src/` (mirror ct-pass-store where it fits).
- Print mechanism, exact wording of texts (German first, English translation), icons.
- Which `ct-utils` calls are missing for the rights table (if any) and adding them upstream (§3).
- Order of the work, as long as the server change (§7) ships before or with the extension.
