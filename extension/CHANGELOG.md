# Changelog

## Unreleased

**After the update, the operator opens Einstellungen, then "Zugriff", once** and revokes the right that admins no longer
have; see [docs/ct-guests.md](../docs/ct-guests.md#the-access-page).

- New look, closer to ChurchTools and the Infoscreen Designer (`ct-extension-utils` 0.2.2): cards on a grey ground,
  clearer buttons, the green of the "Dienstplan" app for "Anlegen" and "Speichern". On a phone a menu button opens the areas.
- Dark mode: cards, fields and dialogs have a dark ground instead of a white one.
- Admins read the `access` category but no longer edit it; the pages never let them change it (#52).
- The wizard and "Reparieren" ask before they grant anything, naming each group or person with ID, member count and
  rights (#52).
- The rights check also lists whoever else can read the data of `settings` or `guests`, e.g. a former API user (#52).
- Running the wizard again shows all steps, prefilled with what is stored (#52). Choosing another group there moves the
  rights to it like "Gruppe ändern": the replaced group loses them (#108).
- "Gruppe ändern" works on exactly the groups its question names, which now also lists the other role's group; when
  someone changed them meanwhile, it stops. Rights the old group keeps for all categories are reported (#68).
- The rights check also lists who can change or delete the categories themselves (#58).
- Saving a guest that somebody else changed or deleted meanwhile saves nothing, says so and offers to reload (#56).
- Two guests can't get the same username any more, not even when two people save at the same moment. Existing duplicates
  are marked in the guest list (#57).
- The guest form always shows a guest's stored VLAN and keeps it, also when the settings offer no VLANs (#53).
- The guest form and the prefix setting refuse usernames that can't log in: with a space, `#`, `"`, `\`, two dots in a
  row, a dot at the end or an `@` without a domain (#61). An existing guest with such a name needs a new one.
- The hint below the guest list names all delays, not only the one of a deleted guest (#66).

## 1.0.1 (2026-12-25)

- Dependencies updated for all open npm advisories (#44): `axios`, and `minimatch`, `glob` and `editorconfig`
  (development only). No change in how the extension works; the setup wizard doesn't have to run again.

## 1.0.0 (2026-12-12)

A breaking release: it needs the ct-radius server 1.1.0 (tag `v1.1.0`) and a one-time run of the setup wizard (see
[docs/ct-guests.md](../docs/ct-guests.md#setup)). Until the wizard has run, guest management is down; WiFi logins keep
working.

- Rebuilt on ct-extension-utils and ct-utils (ct-pass-store look); Vuetify removed. German and English texts.
- Two roles: admins and WiFi managers ("WLAN-Verwalter"), derived from the person's ChurchTools rights. Operator: a
  super admin with the module rights `view` and `create custom category`.
- Setup and migration wizard (7 steps: Voraussetzungen, Kategorien, Admin-Gruppe, WLAN-Verwalter-Gruppe,
  ct-radius-API-Nutzer, Gäste & VLANs & Zettel, Fertig). Existing guests and settings are adopted; hand-granted rights
  are offered as the existing groups.
- Rights granted by the wizard: admins, managers, the ct-radius API user (module `view` and read on `settings` and
  `guests`) and the operator (all custom-data rights on the three categories, on their own person).
- Settings pages (Gäste, VLANs, Zettel & Teilen) with revision check; an empty VLAN list together with "VLAN ist
  Pflicht" is refused. Saving with no expected revision overwrites a legacy or invalid value in place.
- Access page: groups, API user, rights check, grant-only "Reparieren", "Recht entziehen" and "Gruppe ändern". Revokes
  remove one ID per call and verify by read-back, restoring anything else that vanished.
- Guests: list, form, permanent access (needs server 1.1.0), print slip and share as text.
- Demo mode (`npm run dev`, `?role=admin|manager|operator|operator-setup`), browser tests and screenshots
  (`npm run test:browser`, `npm run docs:screenshots`), contract run (`npm run test:contract`, reads `contract.local.json`).

## Known limitations

- There is no group search in ct-utils (v0.1.1, the version the extension uses). A group the wizard created before its session was lost (reload, closed
  tab) is not found by name: pick it as an existing group by its ID in step 3 or 4, or delete it in ChurchTools.
- The ct-radius API user's name may show as "Person <id>" for admins who cannot see that person in ChurchTools.
- The contract run (`npm run test:contract`) passed live on 2026-11-21 (password login) and on 2026-11-22 with the
  operator's login token from `contract.local.json`.
- `npm run dev` runs in demo mode only: running the dev server against a real ChurchTools instance (dev proxy with
  login, `--mode real`, `.env`/`VITE_*`) is not ported yet. Build and install the extension to use real data.
