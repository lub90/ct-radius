# Architecture

How ct-radius is built and why: the parts, the way of a login, the data they share, the time limits, where the secrets
are, and what must never change by accident. How to install and run it is in [setup.md](./setup.md), the settings are
in [ct-groups.md](./ct-groups.md) and [ct-guests.md](./ct-guests.md), the attacks and defenses in the
[threat model](./threat-model/README.md). The design specs in `docs/superpowers/specs/` are history; where they differ,
this page is right.

## Parts

```mermaid
flowchart LR
  Device["Device"] -- "EAP (PEAP)" --> AP["Access point / switch"]
  AP -- "RADIUS" --> FR
  subgraph Host["Docker host"]
    subgraph Server["ct-radius-server"]
      FR["FreeRADIUS"] -- "one run per login" --> Node["ct-radius (Node)"]
    end
    Refresh["ct-radius-refresh"] -- "writes" --> Cache[("cache volume")]
    Cache -- "reads" --> Node
  end
  Node -- "encrypted password" --> Backend["ct-pass-store backend"]
  Refresh -- "members, guests" --> CT["ChurchTools"]
  Ext["Extension (in the browser)"] -- "guests, settings" --> CT
```

| Part | Where | Does |
| --- | --- | --- |
| `ct-radius-server` | `freeradius-configs/`, `docker/`, `typescript/` | FreeRADIUS ends the TLS tunnel, checks the password (MSCHAPv2) and answers the access point. For the password and the VLAN it starts the Node program `ct-radius`. |
| ct-radius (Node) | `typescript/src/` | One process per login. Finds the username in the lists, gets the password, answers with password, VLAN and session length. The same program has the commands `refresh`, `health`, `check` and `keygen`. |
| `ct-radius-refresh` | the same image, `setup/docker-compose.yml` | Loads the lists from ChurchTools every 15 minutes. Its healthcheck reports lists that are too old. |
| Cache volume | `ct-radius-cache` | One SQLite file per module, with the list and the time it was loaded. |
| Extension | `extension/` | Runs in ChurchTools in the browser: guests, settings, roles, setup wizard, rights check. Never talks to the server. |
| ChurchTools | outside | Persons, groups, rights, and the extension's data. |
| ct-pass-store backend | outside | Hands out members' secondary passwords, encrypted. |

### Modules

`config.json` lists the modules in the order they are asked. A module answers with a password, with a reject, or not at
all; then the next one is asked. Nobody answers: reject.

- **`ct-groups`** knows the active members of the configured groups. Password: from the ct-pass-store backend.
- **`ct-guests`** knows the guests of the extension. Password: from the guest list.

A new module is a class with the interface `AuthModule` and an entry in `ModuleRegistry.ts`.

## A login

1. The device opens a PEAP tunnel to FreeRADIUS and answers an MSCHAPv2 challenge in it.
2. FreeRADIUS checks its [limits of failed logins](./setup.md#limits-of-failed-logins), then looks for a
   stored answer (memory only).
3. No stored answer: FreeRADIUS runs ct-radius once with the username.
4. ct-radius works out the username and a requested VLAN (`alice#30`) and asks the modules. They read the snapshots; a login of a known name makes no ChurchTools call.
   - Member: ct-radius signs a token with the machine client key, gets the encrypted password from the backend and
     decrypts it with the decryption key.
   - Guest: ct-radius checks the validity period and the VLAN.
5. ct-radius writes the password, the VLAN and the session length to its standard output. FreeRADIUS checks the MSCHAPv2
   answer with them.
6. If a stored answer doesn't fit, FreeRADIUS asks ct-radius once more, so a new password works at once.
7. Success: the answer is stored for a while, the VLAN and `Session-Timeout` into the Access-Accept.

A login refreshes a snapshot itself only when it is missing, older than `maxSnapshotAgeSeconds` or made for other
groups. This is the fallback for a refresh service that doesn't run. A lock file makes sure that only one process
loads a list at a time.

## What the parts agree on

### Extension and server

The extension stores its data as values of the ChurchTools module `ctradius`. The server reads only `guests`.

| Category | Content | Written by | Read by |
| --- | --- | --- | --- |
| `guests` | one value per guest: `username`, `password`, `valid.from`, `valid.to` (`null`: no end), optional `assignedVlan`, `comment` | admins, WiFi managers | extension, server |
| `settings` | one value: VLANs, rules for names and passwords, slip texts, `schema`, `revision` | admins | extension |
| `access` | one value: the two groups, the API user, `schema`, `revision` | operator | extension |

- **One schema for a guest.** `GuestUserSchema` and the characters allowed in a password are defined in `typescript/src/`
  and imported by the extension, so both read a guest the same way.
- **The VLAN rules exist twice on purpose:** in `settings` they guide the form, in the server's `config.json` they
  decide (see [Keep both places in sync](./ct-guests.md#the-extension-form)).
- **A guest record that can't be read is skipped.** The server logs it and loads the others. A username that exists more than
  once is ignored in every record.
- A change to the guest record must be readable by the server version already installed, or the changelog has to name
  the order of the updates.

### Server and ct-pass-store backend

`GET /v1/entries/<person ID>` with a token the server signs itself (Ed25519, valid for 60 seconds, bound to the
backend's URL). The answer is the password encrypted for the decryption key. The problem types `entry-not-found` and
`person-not-found` mean "no password"; every other failure is an error and rejects the login.

### ct-radius and FreeRADIUS

FreeRADIUS reads the attributes from ct-radius' standard output, so nothing else may be written there. ct-radius
passes on only passwords from a fixed set of characters. Logs go to `authorize.log`, or to the container's output for `refresh`.

## Time limits

| What | Limit | Where |
| --- | --- | --- |
| Lists are reloaded | every 15 min | `setup/docker-compose.yml` |
| Refresh service reported unhealthy | lists older than 45 min | `health.ts` |
| A login tries a reload itself | lists older than 60 min | `maxSnapshotAgeSeconds` |
| A login no longer uses a list | older than 24 h | `rejectAfterSnapshotAgeSeconds` |
| No reload by logins after a failed one | 5 min | `SnapshotCache.ts` |
| All reloads of one login together | 6 s | `CtAuthProvider.ts` |
| One ChurchTools request | 5 s in a login, 30 s in the refresh | `CtAuthProvider.ts`, `refresh.ts` |
| One backend request | 3 s | `PassStoreBackendClient.ts` |
| One run of ct-radius | 10 s, then FreeRADIUS stops it | FreeRADIUS' `exec` module |
| Answer cache | 15 min, for a guest at most until the end date | `ct_answer_cache`, `inner-tunnel` |
| Session of a device | 4 h, for a guest at most until the end date | `sessionTimeoutSeconds` |

The limits of a login fit into each other: requests end before the reload, the reload ends before FreeRADIUS stops the
program. Keep that order when you change one. What the delays mean for users:
[How long changes take](./ct-groups.md#how-long-changes-take).

## Which part holds which secret

| Secret | `ct-radius-server` | `ct-radius-refresh` | Extension |
| --- | --- | --- | --- |
| ChurchTools login token (`CT_API_TOKEN`) | yes | yes | no, it uses the session of the person logged in |
| Machine client key and passphrase | yes | no | no |
| Decryption key and passphrase | yes | no | no |
| TLS server key and passphrase | yes | no | no |
| RADIUS shared secrets (`clients.conf`) | yes | no | no |
| Members' passwords | in memory: during a login and in the answer cache | no | no |
| Guests' passwords | cache volume, memory | cache volume, memory | shown to admins and WiFi managers |

The files, their owners and modes are set by `setup/set-permissions.sh`. Where a secret could leave a part, and the
test that prevents it, is in the [leak sweep](./security/leak-sweep.md).

## Security invariants

These hold for every change. The last column is the test that fails when one breaks; paths starting with `tests/` are
in `typescript/`.

| Invariant | Guard |
| --- | --- |
| No log, error or console output of ct-radius holds a password, token, key or passphrase. (A username is logged, whatever was typed into that field.) | `tests/guards/leakSweep.test.ts`, `run-eap-tests.sh --real` |
| Any doubt rejects: an error, a timeout or an unclear answer never lets someone in. | `CtAuthProvider.authorize.test.ts`, `tests/authenticateUser.test.ts`, `tests/guards/leakSweep.test.ts`, `run-eap-tests.sh --real` |
| Only PEAP with MSCHAPv2 inside gets in; FreeRADIUS proxies nothing and drops login requests without a `Message-Authenticator`, unless the operator allows them for a client in `clients.conf`. | `tests/guards/eapMethods.test.ts`, `run-eap-tests.sh` (scenarios 39 to 42), `docker/smoke-test.sh` |
| A login never loads ChurchTools for a name that isn't in the list. | `run-eap-tests.sh --real` (scenario 5) |
| `ct-radius-refresh` gets the ChurchTools URL and token and no other secret. | `tests/guards/healthcheck.test.ts`, `docker/compose-login-test.sh` |
| Secrets come from the environment; `config.json` with one is refused. The machine client key and the decryption key must be encrypted. | `tests/guards/leakSweep.test.ts`, `CtGroupsModule.constructor.test.ts`, `tests/guards/configs.test.ts` |
| ChurchTools and the backend are called over `https` only; with `ct-groups`, switched-off certificate checks are refused. | `AppConfigSchema.test.ts`, `CtGroupsModule.constructor.test.ts`, `tests/guards/configs.test.ts` |
| The cache files are readable by the service user only. | `tests/core/cache/restrictCacheFile.test.ts`, `tests/guards/leakSweep.test.ts` |
| A guest's VLAN must be in the server's `allowedVlans`. | `CtGuestsModule.vlanRules.test.ts` |
| The extension grants only the rights in `extension/src/setup/rights.ts`, plus, for the operator, seeing all categories of the module. | in `extension/tests/setup/`: `rights.test.ts`, `finish.test.ts`, `repair.test.ts`, `group-change.test.ts`, `categories.test.ts` |

## Decisions that stay

Each of these looks like something to improve. The reason why it is so:

- **PEAP with MSCHAPv2.** Every common device supports it without extra software. The price: the server needs the
  password in cleartext, which is why members have a separate password for it in ct-pass-store.
- **A new process per login.** A crash or a leak ends with the login, and FreeRADIUS needs no plugin. The answer cache
  makes up for the start time.
- **Whole lists instead of single lookups.** Logins stay fast and work while ChurchTools is down, and names made up by
  strangers cost ChurchTools nothing. The price is the delay of the refresh.
- **Members' passwords are not in the lists.** They are fetched at each login that isn't cached, so the cache volume
  never holds them.
- **Guests' passwords are in cleartext,** in ChurchTools and in the guest list: MSCHAPv2 needs them, and the slip shows
  them.
- **One image for both services,** built by the operator. The two differ only in what compose passes to them.
- **`ct-groups` before `ct-guests`.** A member's name always means the member, never a guest of the same name.
- **The role in the extension follows the ChurchTools rights,** not the group. What the page shows is then what
  ChurchTools allows. The form's rules only guide; ChurchTools' rights and the server's `config.json` decide.
- **The extension revokes nothing by itself.** The rights check reports, the operator decides.
- **Notifications are left to Docker's health status** for now
  ([#4](https://github.com/wirsindcgks/ct-radius/issues/4)).
