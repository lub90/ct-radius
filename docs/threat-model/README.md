# Threat model

What ct-radius protects, from whom, how, and which risks are accepted. The parts and the way of a login are in
[architecture.md](../architecture.md), every pair of secret and place it could leak to in the
[leak sweep](../security/leak-sweep.md).

This page is not complete. Found something that is missing? Please report it as described in
[SECURITY.md](../../SECURITY.md), not as a public issue.

## Assets

| Asset | Why it matters |
| --- | --- |
| Access to the WiFi/LAN and its VLANs | internal devices and services behind it |
| Members' secondary passwords | log in to the network as that person |
| Guests' passwords | the same for guests |
| ChurchTools login token of the API user | reads the persons, groups and guests this user may see |
| Machine client key and decryption key | together they give every member's secondary password |
| TLS server key | lets someone pose as the RADIUS server |
| RADIUS shared secrets | let someone pose as an access point or as the server |
| Personal data | names in the lists and logs, who logs in when |
| Working logins | without them nobody gets in |

## Attackers

| Attacker | Can |
| --- | --- |
| Someone in reach of the WiFi | send any login, run an access point of their own |
| Someone in the network | reach the server's RADIUS port and other services in their VLAN |
| A member or guest | log in with their own name, ask for a VLAN |
| A WiFi manager | write any guest record, also past the form, through the ChurchTools API |
| An admin of the extension | the same, and change the settings |
| Someone who finds a guest's slip or gets the shared text | read the guest's username and password |
| Someone who controls a package or a build source | put code into the image or the extension |
| Someone with a copy of a log, backup or the repository | read it at leisure |
| Someone who took over `ct-radius-refresh` | use its token, write the cache volume |
| Someone between the server and ChurchTools or the backend | read and change the traffic |

Trusted: root on the Docker host and everybody who may run `docker`, ChurchTools super admins, and whoever runs the
ct-pass-store backend.

## Trust boundaries

| Boundary | What crosses it | Rule |
| --- | --- | --- |
| Device → FreeRADIUS | username, MSCHAPv2 answer | the username is untrusted text; the password itself is never sent |
| Access point → FreeRADIUS | RADIUS packets | only clients in `clients.conf`, with their shared secret |
| FreeRADIUS → ct-radius | the username as one argument | no shell in between |
| ct-radius → FreeRADIUS | password, VLAN, session length | parsed by FreeRADIUS, so only a fixed set of characters |
| ChurchTools → server | persons, groups, guest records | every record is checked against a schema; a guest record is untrusted |
| Backend → server | encrypted passwords | `https` with certificate check; the encryption key is public, so only the certificate proves the sender |
| Cache volume → logins | the lists | trusted: whoever writes them decides who gets in |
| `ct-radius-refresh` → `ct-radius-server` | the cache volume only | separate containers; the refresh has no key and no passphrase |
| Extension → ChurchTools | guests, settings, rights | ChurchTools' rights decide; the form's rules only guide |

## Scenarios

Paths starting with `tests/` are in `typescript/`; `eap` is `freeradius-configs/tests/run-eap-tests.sh`.

### Login

| Attack | Defense | Test |
| --- | --- | --- |
| Log in with a wrong password or an unknown name | rejected; every error and timeout rejects too | `eap`, `eap --real`, `tests/guards/leakSweep.test.ts`, `CtAuthProvider.authorize.test.ts` |
| Use another login method than PEAP with MSCHAPv2, or have a request sent on to another server | no other method is configured outside or inside the tunnel, proxying is off | `eap` (scenarios 39, 40, 42), `tests/guards/eapMethods.test.ts`, `docker/smoke-test.sh` |
| Forge a request of an access point or change an answer on the way | shared secret per access point; login requests with a missing or wrong `Message-Authenticator` are dropped, unless the operator allows a missing one for a client in `clients.conf`, and login answers carry one | `eap` (scenario 41: requests), `docker/smoke-test.sh` |
| Flood ChurchTools with made-up names | a login never loads ChurchTools for an unknown name | `eap --real` (scenario 5) |
| Ask for a VLAN one isn't entitled to (`name#30`) | only the default VLAN and those mapped to the person's groups; guests only their own, and only from `allowedVlans` | `CtGroupsModule.authorize.test.ts`, `CtGuestsModule.authorize.test.ts`, `CtGuestsModule.vlanRules.test.ts` |
| Smuggle attributes into the answer through a password | passwords with other characters than the allowed ones are refused | `tests/types/ChallengeResponse.test.ts`, `tests/guards/leakSweep.test.ts` |
| Take a member's place with a guest of the same name | `ct-groups` is asked first; a guest name that exists twice is ignored | `CtAuthProvider.authorize.test.ts`, `tests/guards/configs.test.ts`, `loadGuestsSnapshot.test.ts` |

### Secrets and data

| Attack | Defense | Test |
| --- | --- | --- |
| Find a secret in a log, an error or the repository | errors are stripped, logs carry names and IDs only; gitleaks and the privacy check on every push | `tests/guards/leakSweep.test.ts`, `extension/tests/guards/`, `secrets.yml` |
| Pose as ChurchTools or the backend | `https` only, certificate checks can't be switched off for the backend; the token for the backend is bound to its URL and valid for 60 seconds | `AppConfigSchema.test.ts`, `CtGroupsModule.constructor.test.ts`, `tests/guards/configs.test.ts`, `MachineToken.test.ts` |
| Read the guests' passwords from the cache volume | files readable by the service user only | `restrictCacheFile.test.ts`, `eap --real` |
| Use `ct-radius-refresh` to get members' passwords | it has no key, no passphrase and no `.env` | `tests/guards/healthcheck.test.ts`, `docker/compose-login-test.sh` |
| Use a stolen machine client key or decryption key | both must be encrypted, an unencrypted one is refused | `tests/guards/configs.test.ts` |
| Slip a changed package into a build | lockfiles fix the versions, and builds install exactly those (`npm ci`); the Node image is pinned by digest | `docker/Dockerfile`, `ct-radius.yml`, `extension.yml` (no test of its own) |

### Extension

| Attack | Defense | Test |
| --- | --- | --- |
| Use the extension without being an admin or manager | ChurchTools checks every call (its part, not tested here); the page shows what the rights allow | `role.test.ts`, `app-state.test.ts`, `App.test.ts` |

## Accepted risks

The owner confirmed all that are not marked "proposed".

| ID | Risk |
| --- | --- |
| `server-cache/removal-delay` | After a removal, new logins remain possible for up to about 30 minutes while the refresh works. |
| `server-cache/outage-list` | During a ChurchTools outage logins use the last list, but only up to a maximum age (`rejectAfterSnapshotAgeSeconds`). |
| `server-cache/refresh-writes-lists` | `ct-radius-refresh` writes the lists that logins trust: whoever takes it over can let someone in. |
| `server/cleartext-passwords` | Guests' passwords are stored in cleartext, and members' passwords are in the server's memory: MSCHAPv2 needs them. |
| `system/trusted-operators` | Root on the host, a ChurchTools super admin and whoever controls the ct-pass-store backend can grant access or read secrets. |
| `ct-groups/group-leaders` | Whoever manages the members of a configured group decides who gets access and which VLAN. |
| `ct-groups/unique-usernames` | That persons' usernames are unique is ChurchTools' job. |
| `freeradius/device-certificate-check` | A device that doesn't check the server certificate can be tricked by a fake access point (see [Configure the devices](../certificates.md#configure-the-devices)). |
| `server/username-in-log` | Usernames are in `authorize.log`, also a password typed into the username field. |
| `extension/form-rules-guide` | The form's rules guide the user; only ChurchTools' rights and the server's `config.json` are binding. |
| `extension/settings-not-atomic` | Settings are compared before saving, but not atomically. |
| `tests/public-test-keys` | The test keys in the repository are public, and contract runs trust the pinned ct-pass-store commit. |
| `docker/update-window` | The system packages in the image are as current as its last build; the operator rebuilds it. |
| `extension/slip-holder` | Whoever has a guest's slip or shared text can log in as that guest. |
| `server/keys-next-to-passphrases` | The encrypted keys and `.env` with their passphrases are in the same folder: whoever copies the whole folder has both. |
| `server/log-retention` | The logs hold usernames and login times and grow without limit; the operator rotates and deletes them (see [Rotate the log files](../setup.md#rotate-the-log-files)). |
| `system/old-repository-address` | Older documentation names the repositories' previous GitHub address. GitHub redirects it only as long as nobody creates a repository of the same name there; the previous account stays with the maintainer, who doesn't reuse the names. |

## Files

- `README.md`: this page, the whole system. One file is enough for the size of the project.
