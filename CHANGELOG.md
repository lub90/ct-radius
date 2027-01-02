# Changelog

The ct-radius server. The ChurchTools extension has its own changelog: [extension/CHANGELOG.md](extension/CHANGELOG.md).

## Unreleased

### Changed

- **Devices log in again every 4 hours** (#54): every accept carries `Session-Timeout` and `Termination-Action`, so
  changes in ChurchTools also reach devices that stay connected. The new optional setting `sessionTimeoutSeconds`
  changes the time (`0`: no limit). A guest's session and cached answer end with the end date. Check that your access
  points follow the attribute: [Session length](docs/setup.md#session-length).
- The repositories of ct-radius and ct-pass-store have a new address; GitHub redirects the old ones. ct-radius
  reads the ct-pass-store backend's error types with the old and the new address, so any backend version works (#127).
- **Limits of failed logins** (#51): after 5 failed logins of a device with a username, or 20 of a username over all
  devices, FreeRADIUS pauses it for 5 minutes; devices that logged in within the last 24 hours aren't affected by the
  second limit. See [Limits of failed logins](docs/setup.md#limits-of-failed-logins).
- FreeRADIUS handles at most 8 requests at a time, and `docker-compose.yml` limits the memory and the processes of
  `ct-radius-server` (#51). Copy `mem_limit` and `pids_limit` if you keep your own file.
- A malformed username is answered with exit code 0 instead of 1 (#51).
- **A list older than 24 hours is no longer used** (#55): when ChurchTools can't be reached for that long, logins are
  rejected and the log says why. The limit is the new setting `rejectAfterSnapshotAgeSeconds` in `ct-groups` and
  `ct-guests`; a config without it keeps loading.
- When no guest record in ChurchTools is usable, deleted guests still leave the old list (#55).
- **The example config asks for a guest VLAN** (#53): `vlansRequired: true` with VLANs that members don't use. Your own
  `config.json` keeps working as it is, but check it: unless your access points' default network is meant for guests, set
  `vlansRequired: true`, and list only VLANs in `allowedVlans` that members don't use. Before that, give every guest
  named in the refresh log a VLAN, or they are rejected. See
  [docs/ct-guests.md](docs/ct-guests.md#the-extension-form) for what each combination of settings means.
- With `vlansRequired: false`, each refresh logs one line naming the guests without a VLAN (#53).
- A password longer than 256 characters is refused, the most MSCHAPv2 allows; the refresh log names such a guest (#104).
- The refresh log also names guests whose username can't log in, e.g. because of a space or `#` (#61).
- **An `authorize.log` that can't be opened no longer rejects every login** (#76); the start check of `ct-radius-server`
  reports it.
- **`build-docker.sh` always installs the current Ubuntu and FreeRADIUS packages** (#60); before, a rebuild could reuse old
  ones from Docker's cache. Rebuild once a month:
  [Updates of Ubuntu and FreeRADIUS](docs/setup.md#updates-of-ubuntu-and-freeradius).
- **`radius.log` has one line per login with the final result** (#59) and the reason of a reject, also for wrong
  passwords, pauses and logins from the cache: [See who logged in](docs/setup.md#see-who-logged-in).
- **FreeRADIUS accepts only PEAP with MSCHAPv2** (#78): PEAP is offered at once, no other method is available outside its
  tunnel, and nothing is proxied. Login requests without a `Message-Authenticator` get no answer; WiFi logins always have one,
  but the server test of some controllers doesn't. Remove a
  `require_message_authenticator` you may have set in your `clients.conf`, it overrides this. See
  [Configure your RADIUS clients](docs/setup.md#configure-your-radius-clients).

## 1.1.1 (2026-12-25)

**Check your `config.json` before the update**: a config with unknown or removed keys is now refused, and then no WiFi
login works. See [Upgrading from 1.1.0 to 1.1.1](docs/setup.md#upgrading-from-110-to-111).

### Changed

- **`config.json` is checked strictly** (#10): an unknown key at any level (a typo such as `vlanMaping` or
  `usernameFeldName`) is an error that names the key and its path, instead of being ignored. A config that loaded
  before can therefore be refused after the update: check it against `setup/config-reference.jsonc`.
- A module block that isn't listed in `modules` is ignored with a warning.
- **`cacheTimeout` and `unknownNameSeconds` are removed** (#18): 1.1.0 accepted them with a warning; now a config
  that still has them is refused (`removed after v1.1.0 (no longer used); delete it from config.json`). Delete both
  from `ct-groups` and `ct-guests` before the update.

### Security

- Dependencies updated for all open npm advisories (#44): `http-cache-semantics` (high), `axios`, `semver`, and `sqlite3`
  6 instead of 5 with its old `node-gyp`. The cache files keep their format.

## 1.1.0 (2026-12-12)

A breaking release. It needs the new ct-pass-store backend and, for guests, the extension 1.0.0. Upgrade in the order
of [Upgrading from 1.0.0 to 1.1.0](docs/setup.md#upgrading-from-100-to-110); from step 3
until the containers are up again, WiFi logins don't work.

### Changed

- **Member passwords come from the ct-pass-store backend.** ct-radius is a registered machine client with its own
  Ed25519 key (`keygen` command, `machine-client.pem`, `CT_GROUPS_MACHINE_CLIENT_KEY_PWD`) and signs a short-lived
  token per request. New `ct-groups.credentials` fields: `backendUrl`, `machineClientId`, `pathToMachineClientKey`.
  The ChurchTools API user no longer needs rights on ct-pass-store's categories.
- **A refresh service loads ChurchTools.** The new `ct-radius-refresh` container loads usernames, group assignments
  and guests every 15 minutes into a shared cache volume; logins read only these lists. It gets only `CT_SERVER_URL`
  and `CT_API_TOKEN`, no key and no passphrase. `refresh-now.sh` loads at once.
- Cache paths must be under `/ct-radius/cache/`; a path elsewhere is an error in the refresh service.
- `cacheTimeout` and `unknownNameSeconds` are no longer used (a warning names them while they are still in the config).
- The secrets file is `.env` (before: `var.env`); the container's service user has uid and gid 65998 (before: 998).
- One image (`docker/Dockerfile`) instead of `ct-radius-base` plus `ct-radius-server`.
- Answer cache in FreeRADIUS: a successful answer is reused for 15 minutes; a changed password is checked again.

### Added

- Healthcheck of `ct-radius-refresh` (`health` command): unhealthy when a list is missing, made for another config or
  older than 45 minutes.
- Start check of `ct-radius-server` (`check` command): reports once in the container log whether the keys and
  passphrases for member logins load.
- `docker-compose.yml` stops with a message when `CT_SERVER_URL` or `CT_API_TOKEN` is missing in `.env`.
- Permanent guest access (guests without an end date), created in the extension 1.0.0.

### Tests

- Unit tests, real EAP logins (PEAP/MSCHAPv2 with `eapol_test`), a container test of the shipped compose setup, a
  contract run against a ChurchTools test instance and a manual run against the deployed ct-pass-store backend of the
  test instance; see [docs/testing.md](docs/testing.md).

## 1.0.0

The version before 1.1.0 (git tags `v0.1.0`, `v0.1.1`).
