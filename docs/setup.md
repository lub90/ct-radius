# Setup of ct-radius

## Prerequisites

- 📡 **Network hardware with WPA Enterprise support**  
  Your access points and switches must support WPA Enterprise authentication. Please consult the manuals from your hardware vendor to confirm compatibility.

- 🔐 **ChurchTools ct-pass-store extension and its backend**  
  ct-radius relies on the [ct-pass-store extension](https://github.com/lub90/ct-pass-store) for managing secondary passwords, and gets the encrypted passwords from the ct-pass-store backend. If you are not already using it, install the extension and its backend. Further information and installation instructions can be found in the [ct-pass-store README](https://github.com/lub90/ct-pass-store/blob/main/README.md).

- 🔒 **Must-haves for ChurchTools and the backend**
  - **Publicly trusted TLS certificates** (e.g. Let's Encrypt) for ChurchTools (`CT_SERVER_URL`) and the ct-pass-store backend. A certificate from your own CA is not supported: the refresh may work, but every login that needs the backend fails with "unable to verify the first certificate" ([issue #1](https://github.com/lub90/ct-radius/issues/1)).
  - **Clocks in sync** (NTP) on the ct-radius host and the backend host. The backend only accepts tokens whose timestamps are within about 30 seconds of its own clock.
  - **The exact backend URL**: `backendUrl` in ct-radius' `config.json` must be exactly the `backendUrl` set in ct-pass-store's settings (a trailing slash is removed automatically).

- 🐳 **Server to run the Docker container**  
  You need a machine with Docker and Docker Compose to host the ct-radius containers. We strongly recommend running it on a local server within your network for in-house deployment. Resource requirements are small. The image is built for amd64 and arm64, so a small home server such as a Raspberry Pi with a 64-bit OS should work; a test on a real Raspberry Pi is still open (CI only emulates arm64). The project is security-wise not designed to run on a publicly available domain.

- ⚠️ **Knowledge of network and server administration**  
  A solid understanding of network administration is strongly advised, as misconfiguration can lead to serious IT security issues. Familiarity with server management and Docker administration is also recommended.



## Create API user in ChurchTools

ct-radius needs to look up persons and groups in ChurchTools. For this, you must create a valid ChurchTools user with read access rights.

Create a new ChurchTools user (the name is only for identification and will not be displayed to others). The new user must have the following rights:
- See all persons and their usernames  
- See all groups and their members (at least the groups configured in `wifiAccessGroups` and `vlanMapping`: ct-radius reads these groups and their members every 15 minutes, and the refresh fails without this right)  
- Without guests: nothing else. ct-groups reads only persons and groups; the ctradius extension doesn't have to be installed.

If you use guests (the [ct-guests](./ct-guests.md) module), this user also needs `view` on the ctradius extension (module `ctradius`) and view category and view data on its categories `settings` and `guests`. **You don't grant these by hand:** the extension's setup wizard grants them to the person you pick in its step 5 (see [ct-guests Setup](./ct-guests.md#setup)). The group-read rights above stay yours to give. Without one of these rights the guest refresh fails, and logins keep using the last guest list that was loaded. ChurchTools then answers **401**, not 403, so the log says e.g. `GET /custommodules/ctradius: ChurchTools answered 401 (...)`, and ChurchTools' own message in the brackets names the missing right (e.g. `Keine ausreichende Berechtigung. Die Berechtigung "... sehen (view) - ctradius" ist notwendig.`). Here a 401 means a missing right, not a wrong token (measured on 2026-12-06).

This user needs no rights on the categories of the [ct-pass-store extension](https://github.com/lub90/ct-pass-store) any more (previously it had to be added as a `Read Access User`). ct-radius now gets the encrypted passwords from the ct-pass-store backend as its own registered machine client, see [Create the machine client key](#create-the-machine-client-key-and-register-it-in-ct-pass-store) below.



## Rollout order

ct-radius no longer reads passwords directly from ChurchTools and there is no fallback to the old way, so ct-pass-store and ct-radius must be switched together: first deploy the new ct-pass-store backend and run the extension's migration, then update ct-radius ([checklist](#upgrading-from-100-to-110)). The must-haves for the backend are listed under [Prerequisites](#prerequisites).

For a fresh installation the normal flow below (generate the files, build the image, add the credentials including `CT_GROUPS_MACHINE_CLIENT_KEY_PWD`, run `keygen`, configure, set permissions, start) covers the same steps.



## Upgrading from an earlier version

### Upgrading from 1.1.0 to 1.1.1

1. Check your `config.json` against `setup/config-reference.jsonc` **before** the update. Since 1.1.1 ct-radius refuses a
   config with an unknown key at any level, and also `cacheTimeout` and `unknownNameSeconds` (delete them from
   `ct-groups` and `ct-guests`). With a refused config no login works; the error names every key and its path.
2. Pull the new version and rebuild the image (see "Building the docker container").
3. Recreate the containers: `sudo docker compose up -d`.

The cache files and all other settings stay as they are.

### Upgrading from 1.0.0 to 1.1.0

1.1.0 is the version tagged `v1.1.0`; 1.0.0 is the version before it (tags `v0.1.0`, `v0.1.1`). Do the steps in this order. "Repository" means your clone of ct-radius, "folder" the folder of your Docker container. From step 3 until step 10 the WiFi logins don't work.

1. **ct-pass-store first:** deploy the new ct-pass-store backend and run the extension's migration (see [Rollout order](#rollout-order)). Check the must-haves under [Prerequisites](#prerequisites): exact `backendUrl`, clocks in sync, publicly trusted TLS for ChurchTools and the backend.
2. **Repository:** pull the new version (`git pull`) and rebuild the image (see [Building the docker container](#building-the-docker-container)). The old `ct-radius-base` image is no longer used; remove it, if present, with `docker image rm ct-radius-base` (`docker image prune` removes the dangling layers of the old `ct-radius-server`).
3. **Folder:** stop the containers and remove the cache volume: `sudo docker compose down -v` (cache files of an earlier version belong to the old uid; the first refresh rebuilds them).
4. **Folder:** rename the secrets file, `sudo mv var.env .env`, and add `CT_GROUPS_MACHINE_CLIENT_KEY_PWD` with a new long random value (e.g. with `sudo nano .env`; see [Add credentials](#add-credentials)).
5. **Folder:** create the machine client key with `keygen` and register the client in ct-pass-store (see [Create the machine client key](#create-the-machine-client-key-and-register-it-in-ct-pass-store)).
6. **Folder:** keep a copy of your `docker-compose.yml` (`sudo cp docker-compose.yml docker-compose.yml.old`), copy the new `setup/docker-compose.yml` from the repository over it and carry over your own changes (ports, container names, other mounts). `generate-necessary-files.sh` never overwrites existing files, so this is a manual step. The new file uses `.env` instead of `var.env`, mounts `machine-client.pem` and the cache volume in `ct-radius-server`, and adds the `ct-radius-refresh` service (user `65998:65998`, with its healthcheck; it gets only `CT_SERVER_URL` and `CT_API_TOKEN` from `.env`, no key and no passphrase). Without the `machine-client.pem` mount every login is rejected with "Machine key file ... cannot be read". The [reference sections below](#what-changed-reference) list the parts if you edit the file by hand.
7. **Folder:** update `config.json` (compare with `setup/config.json` in the repository):
   - move the cache paths under `/ct-radius/cache/`: `"pathToCacheFile": "/ct-radius/cache/groups-cache.sqlite"` in `ct-groups` and `"cachePath": "/ct-radius/cache/guest-cache.sqlite"` in `ct-guests`;
   - remove `cacheTimeout` (and `unknownNameSeconds`, if present) from both modules (1.1.0 only warns about them, later versions refuse the config);
   - add `backendUrl`, `machineClientId` and `pathToMachineClientKey` to `ct-groups.credentials` (see [ct-groups](./ct-groups.md#credentials-section)); without them ct-radius fails at startup with a message naming the missing fields;
   - if ct-guests has `vlansRequired: true`, make sure `allowedVlans` lists your guest VLANs (see [VLAN rules and checks](./ct-guests.md#vlan-rules-and-checks)).

   Make sure the ct-radius ChurchTools account can read the configured groups and their members (see [Create API user in ChurchTools](#create-api-user-in-churchtools)).
8. **Repository:** run `set-permissions.sh` (from the `./setup` directory, see [Update file access rights](#update-file-access-rights)). It gives group 65998 access, including to `machine-client.pem`.
9. **Folder:** copy `setup/refresh-now.sh` from the repository into the folder, also if you have an older copy (see [Load ChurchTools changes at once](#load-churchtools-changes-at-once-refresh-nowsh)). An older copy passes `--env /ct-radius/.env`, which `ct-radius-refresh` no longer has, and fails with `Env file not found at path: /ct-radius/.env. ct-radius-refresh gets CT_SERVER_URL and CT_API_TOKEN from its environment and has no .env: copy the new setup/refresh-now.sh and setup/docker-compose.yml ...`.
10. **Folder:** start everything: `sudo docker compose up -d`.
11. **Folder:** check the result. `sudo docker compose logs ct-radius-refresh` shows `Refresh of module ct-groups succeeded.` (and the same for `ct-guests`); `sudo docker compose ps` shows `ct-radius-refresh` as `(health: starting)` and then `(healthy)` (see [Is the refresh working?](#is-the-refresh-working-healthcheck)). Then try a login. If the log shows `SQLITE_CANTOPEN: unable to open database file`, step 3 was skipped: run `sudo docker compose down -v` and `sudo docker compose up -d`. If it shows `Cache file of ct-groups (...) is not under /ct-radius/cache/`, the cache paths of step 7 are missing in `config.json`.
12. **ChurchTools:** install the extension 1.0.0 and run its setup wizard (see [ct-guests Setup](./ct-guests.md#setup)). Until the wizard has run, guest management in ChurchTools is down; WiFi logins keep working.

Use `-u 65998:65998` instead of `-u 998:998` for commands in the container from now on.

### What changed (reference)

The checklist above covers the following changes. The sections explain each of them and the manual edits; follow the checklist for the order.

#### Upgrading to `.env` and the service user 65998

Since 2026-12 the secrets file is called `.env` (before: `var.env`), and the container's service user `freerad` has uid and gid 65998 (before: 998, which on Ubuntu hosts is the group `systemd-network`). Run steps 1, 3, 4 and 6 in your container's folder, steps 2 and 5 in the cloned repository:

1. Stop the containers and remove the cache volume, whose files belong to the old uid: `sudo docker compose down -v`. The first refresh rebuilds it.
2. Pull the new version and rebuild the image (see "Building the docker container").
3. Rename the secrets file: `sudo mv var.env .env`.
4. Change the names and the user in your `docker-compose.yml` (or copy the new `setup/docker-compose.yml`): `sudo sed -i -e 's#var\.env#.env#g' -e 's#"998:998"#"65998:65998"#' docker-compose.yml`. The `sed` keeps your container names as they are; to set them in `.env` (see [Start your Docker container](#start-your-docker-container)), copy the new file instead (and carry over your own changes).
5. Run `set-permissions.sh` (from the `./setup` directory). It gives group 65998 access and warns if a `var.env` is still there or if the host has a group of its own with id 65998.
6. Start everything: `sudo docker compose up -d`.

If you skipped step 1, `sudo docker compose logs ct-radius-refresh` shows `Refresh of module ct-groups failed: SQLITE_CANTOPEN: unable to open database file`, and logins are rejected. Run `sudo docker compose down -v` and `sudo docker compose up -d`.

#### Upgrading to the refresh service (`ct-radius-refresh`)

Earlier versions loaded group data on demand. Now a second service, `ct-radius-refresh`, loads usernames, group assignments and guests every 15 minutes (see [How long changes take](./ct-groups.md#how-long-changes-take)). The changes:

1. The image: pull the new version and rebuild it (see "Building the docker container"). The old `ct-radius-base` image is no longer used after the rebuild; remove it, if present, with `docker image rm ct-radius-base` (`docker image prune` removes the dangling layers of the old `ct-radius-server`).
2. `docker-compose.yml`: the `ct-radius-refresh` service and the `ct-radius-cache` volume, including the `ct-radius-cache:/ct-radius/cache` mount in `ct-radius-server` (or copy the new `docker-compose.yml` from the repository). `generate-necessary-files.sh` never overwrites existing files. If you edit the file by hand, these are the parts to add (as in `setup/docker-compose.yml`, which already uses `.env`; `$$` is compose's way of writing the shell's `$`):

   ```yaml
   services:
     ct-radius-server:
       # ... your existing settings ...
       volumes:
         # ... your existing mounts ...
         - './machine-client.pem:/ct-radius/machine-client.pem'
         - 'ct-radius-cache:/ct-radius/cache'

     ct-radius-refresh:
       container_name: ${CT_RADIUS_REFRESH_CONTAINER:-ct-radius-refresh}
       image: ct-radius-server:latest
       user: "65998:65998"
       environment:
         CT_SERVER_URL: ${CT_SERVER_URL:?set CT_SERVER_URL in .env}
         CT_API_TOKEN: ${CT_API_TOKEN:?set CT_API_TOKEN in .env}
       volumes:
         - './config.json:/ct-radius/config.json'
         - 'ct-radius-cache:/ct-radius/cache'
       restart: unless-stopped
       healthcheck:
         test: ["CMD", "node", "/ct-radius/dist/index.js", "health", "--config", "/ct-radius/config.json"]
         interval: 5m
         timeout: 30s
         start_period: 5m
         retries: 1
       entrypoint: ["/bin/sh", "-c", "trap 'kill $$pid 2>/dev/null; exit 0' TERM INT; while true; do node /ct-radius/dist/index.js refresh --config /ct-radius/config.json & pid=$$!; wait $$pid; sleep 900 & pid=$$!; wait $$pid; done"]

   volumes:
     ct-radius-cache: {}
   ```
3. **The cache paths in your `config.json` move to `/ct-radius/cache/...`** (e.g. `/ct-radius/cache/groups-cache.sqlite` for `pathToCacheFile` and `/ct-radius/cache/guest-cache.sqlite` for `cachePath`), and `cacheTimeout` (and `unknownNameSeconds`, if present) goes from `ct-groups` and `ct-guests`. **If the paths stay at the old locations, the refresh service writes its lists where FreeRADIUS never reads them, and logins fall back to slow reloads** (so the refresh service and its healthcheck fail with `Cache file of <module> (<path>) is not under /ct-radius/cache/` for a cache path elsewhere). The two modules need different files; the refresh service refuses to run if both use the same one. Old cache files may be deleted; the first refresh rebuilds everything. In 1.1.0, as long as `cacheTimeout` is still in the config, every login and every refresh logs the warning `ct-groups: 'cacheTimeout' is no longer used and can be removed from the config` (and the same for `ct-guests`). Versions after 1.1.0 refuse such a config with `- cacheTimeout: removed after v1.1.0 (no longer used); delete it from config.json`.
4. The ct-radius ChurchTools account must be able to read the configured groups and their members (see "Create API user in ChurchTools"). It needs rights on the ctradius extension only if you use guests.
5. If ct-guests has `vlansRequired: true`, `allowedVlans` must list your guest VLANs (the default is an empty list). Otherwise ct-radius refuses to start, so member logins fail too, not just guest logins (see [VLAN rules and checks](./ct-guests.md#vlan-rules-and-checks)).
6. After `sudo docker compose up -d`, check `sudo docker compose logs ct-radius-refresh`: every 15 minutes it should show one line per module with the message `Refresh of module ct-groups succeeded.` and `Refresh of module ct-guests succeeded.` (level `INFO`). A failure looks like `Refresh of module ct-groups failed: <reason>` (level `ERROR`), for example `ct-groups: GET /groups/71/members: ChurchTools answered 403 (<ChurchTools' message>)` when the account can't read a group; the old list stays in use until a refresh succeeds. The authorize log should no longer show reloads for known users. To refresh by hand, run `sudo ./refresh-now.sh` in the container's folder (see [Load ChurchTools changes at once](#load-churchtools-changes-at-once-refresh-nowsh)).

#### Upgrading to the machine client (ct-pass-store backend)

ct-radius gets the encrypted passwords from the ct-pass-store backend as a registered machine client: `CT_GROUPS_MACHINE_CLIENT_KEY_PWD` in `.env`, the key from `keygen` (registered in ct-pass-store), the mount `./machine-client.pem:/ct-radius/machine-client.pem` in `ct-radius-server`, and `backendUrl`, `machineClientId` and `pathToMachineClientKey` in `config.json`. An old `config.json` without the new fields makes ct-radius fail at startup with a message naming the missing fields.

#### Upgrading to the refresh service with ChurchTools credentials only

`ct-radius-refresh` loads the lists from ChurchTools and needs nothing else: no key, no passphrase, no `.env`. Its service in `docker-compose.yml` therefore has no `env_file`, no `.env` mount and no `machine-client.pem` mount, but an `environment` block with `CT_SERVER_URL: ${CT_SERVER_URL:?...}` and `CT_API_TOKEN: ${CT_API_TOKEN:?...}` (Compose fills in both values from the `.env` next to the file and stops if one is missing), and its refresh loop and healthcheck run without `--env` (see the snippet above). Copy the new `setup/refresh-now.sh` too: an older copy passes `--env /ct-radius/.env` and fails. `ct-radius-server` keeps `.env` and the keys: member logins need both passphrases. If one is missing there, member logins are rejected and the log names the variable (`ct-groups: CT_GROUPS_MACHINE_CLIENT_KEY_PWD must be set for member logins`); guest logins keep working. The start check of `ct-radius-server` reports this once in its container log (see [Start your Docker container](#start-your-docker-container)). A cache path outside `/ct-radius/cache/` is now an error in the refresh service and its healthcheck (before: a warning), so the service turns unhealthy instead of looking fine while logins can't see its lists.

#### Upgrading to the healthcheck

Since 2026-12 `ct-radius-refresh` has a Docker healthcheck (see [Is the refresh working?](#is-the-refresh-working-healthcheck)). `generate-necessary-files.sh` never overwrites an existing `docker-compose.yml`, so for an existing installation:

1. Pull the new version and rebuild the image (see "Building the docker container"); the `health` command is new in it.
2. Copy the `healthcheck` block of the `ct-radius-refresh` service from `setup/docker-compose.yml` into your `docker-compose.yml` (or copy the new file and carry over your own changes).
3. Recreate the containers: `sudo docker compose up -d`.



## Download the latest release

The project is already set up so that configuration can be done on a file basis. To get started, you must first clone or download the entire repository of ct-radius ([https://github.com/lub90/ct-radius](https://github.com/lub90/ct-radius)) to your host machine. The latest stable version is available on the **main** branch.

To clone the repository, run:

```bash
git clone https://github.com/lub90/ct-radius.git
cd ct-radius
```

Alternatively, you can download the main branch as a ZIP file directly from GitHub. Simply click on the green **Code** button in the repository, select **Download ZIP**, and then extract the archive to your desired location. This provides the same files as cloning, without requiring Git.



## Building the docker container

Enter the `./setup` directory in the downloaded/cloned ct-radius repository. Run the following script to build the Docker container; it also works when started from any other directory as `setup/build-docker.sh`. Run it as a member of the `docker` group, otherwise with `sudo`:

```bash
cd setup
./build-docker.sh
```

The script builds one image, `ct-radius-server:latest`, for the architecture of the machine (amd64 or arm64). On small hardware the first build can take a while. It needs internet access (Ubuntu packages, the Node image, npm and the ct-utils git dependency).

### Updates of Ubuntu and FreeRADIUS

The image holds Ubuntu and FreeRADIUS packages, and a running container never updates them. **Rebuild the image once a month**, and at once when a security update of FreeRADIUS or OpenSSL is announced for Ubuntu 24.04. No new ct-radius version is needed for this:

1. Build the image: `./build-docker.sh` in the `setup` directory (as above). Each build fetches the current Ubuntu image and installs the current packages; a second build on the same day reuses the first one's (`./build-docker.sh --no-cache` doesn't).
2. In your container's folder, start the containers with the new image: `sudo docker compose up -d`. WiFi logins fail for the few seconds of the restart.
3. Check that it runs: `sudo docker compose ps` and `sudo docker compose logs ct-radius-server`. The installed version: `sudo docker compose exec ct-radius-server freeradius -v`.

`docker image prune` removes the old image. Node and the npm packages are pinned; their updates come with a new ct-radius version.



## Generate the files

Create a new folder on your host machine for your Docker container's files. This folder will hold all certificates, configuration files, and log files for ct-radius.

After creating the folder, run the following script to generate the necessary files. It will ask you for the location of your folder:

```bash
./generate-necessary-files.sh
> 📂 Enter the path where you want to generate the files: _
```



## Add the server certificates

ct-radius requires three server certificate files: `server.key`, `server.pem`, and `ca.pem`.

If you do not already have certificates for your current WiFi setup, you need to create them. Follow the instructions in [the certificate guide](./certificates.md) to generate these files. Once generated, copy them into the folder you prepared for your Docker container.



## Copy over the decryption file from your ct-pass-store extension

Your [ct-pass-store extension](https://github.com/lub90/ct-pass-store) provides a private key used to encrypt secondary passwords in the ChurchTools database. ct-radius requires this file to obtain cleartext passwords for the MSCHAPv2 challenge-response process.

Copy the private key file that you obtained during your [ct-pass-store extension](https://github.com/lub90/ct-pass-store) installation into the folder you created for your Docker container and rename it to `decryption.pem`.

ct-radius fetches the encrypted password from the ct-pass-store backend and decrypts it locally with this key.


## Create the machine client key and register it in ct-pass-store

ct-radius identifies itself to the ct-pass-store backend with an Ed25519 key. This key is separate from the decryption key. Create it once with the `keygen` command, before the first start of the container. The Docker image must already be built (see "Building the docker container" above). Run the command in the folder you created for your Docker container. Its `.env` must contain `CT_GROUPS_MACHINE_CLIENT_KEY_PWD`, the passphrase of the new key (the file is explained under [Add credentials](#add-credentials)). Set it to a new long random value first: the value from the template is public, and `keygen` doesn't refuse it. Like the build, run the command as a member of the `docker` group, otherwise with `sudo`:

```bash
docker run --rm -v "$PWD:/out" -v "$PWD/.env:/in/.env:ro" ct-radius-server:latest node /ct-radius/dist/index.js keygen --out /out/machine-client.pem --env /in/.env
```

Options: `--out <path>` (required), `--env <path>` (read the environment variables, i.e. the passphrase, from this file the same way ct-radius does at runtime, so quotes around values are handled correctly) and `--client-id <id>` (default `ct-radius`; 3-40 characters of `a-z`, `0-9`, `-`). Do not pass `.env` with Docker's `--env-file` here, as that would include the quotes in the passphrase. `keygen` refuses to overwrite an existing file and writes the key with mode `600`.

The command prints the client id and the public key. Then a member of ct-pass-store's admin group adds the client on the extension's access page with:

- the **id** (as printed, default `ct-radius`; must equal `machineClientId` in `config.json`),
- a **name** (for identification only),
- the printed **public key**,
- the permission **`entries:read`**.

See the [ct-pass-store documentation](https://github.com/lub90/ct-pass-store) for details on the access page and the backend setup. Afterwards run `set-permissions.sh` (see below), so that the container can read `machine-client.pem`.

**Wait five minutes before the first member login.** The backend caches its access settings for up to 300 seconds, so right after the client is registered (or its key is changed) it still rejects ct-radius: `authorize.log` shows `Backend ... answered 401: invalid-token` and member logins are rejected. This goes away by itself; guest logins aren't affected.



## Configure ct-radius

ct-radius is primarily configured through the `config.json` file located inside your container’s directory. This file defines how authentication, authorization, and VLAN assignment are handled. Adjust the configuration according to your environment and requirements.

A default `config.json` looks like this:

```json
{
  "allowRequestedVlan": true,
  "vlanSeparator": "#",
  "modules": [
    "ct-groups"
  ],
  // Module configuration starts here
  "ct-groups": {
    ...
  }
}
```

**ct-radius checks every key.** A key it doesn't know, at any level, stops it with an error that names the key and its path, e.g. `- vlanMapping.defaultVLAN: unknown key (check its spelling against setup/config-reference.jsonc)`. Before, such a typo was ignored without a message (a misspelled `vlanMapping` put every member into the default VLAN). The error shows up where the config is read: in `authorize.log` for every login (which is then rejected), and in the logs and healthcheck of `ct-radius-refresh`. [`setup/config-reference.jsonc`](../setup/config-reference.jsonc) lists every key. A module block whose module isn't in `modules` (e.g. a `ct-guests` block without `"ct-guests"` in `modules`) is no error but ignored; ct-radius logs a warning for it.

### Basic ct-radius section

As shown above, the core ct-radius configuration only requires a few essential settings:

- **allowRequestedVlan**: Enables users to request a specific VLAN by appending it to their username.
- **vlanSeparator**: Defines the character used to separate the username from the requested VLAN. For example, `username#110` requests VLAN `110` for user `username`. This setting is only relevant when `allowRequestedVlan` is `true`.
- **sessionTimeoutSeconds** (optional, default `14400`): Seconds until a connected device has to log in again, see [Session length](#session-length). `900` to `2592000`, or `0` for no limit.
- **modules**: A list of active modules. Each module is responsible for validating a username, optionally assigning a VLAN ID, and providing the cleartext password required for the MSCHAPv2 challenge–response mechanism.  
  If a module does not recognize a username, the request is passed to the next module in the list. If no module can handle the username, the authentication request is rejected. Modules are evaluated in the order they appear in this array. Keep `ct-groups` before `ct-guests`: a list that is missing or too old stops all modules after it.

### Modules section

Most of the detailed configuration happens within the module definitions. Modules determine how users are authenticated, how VLANs are assigned, and how passwords are retrieved. Each module has its own configuration block inside `config.json`, placed after the basic ct-radius settings. It starts with the name of the module. Only modules listed in the `modules` array must be configured.

Currently, the following modules are available:

- **`ct-groups`**: Grants WiFi access and optionally assigns VLAN IDs based on ChurchTools group membership. Its configuration is documented in [ct-groups](./ct-groups.md).
- **`ct-guests`**: Guest access with time-limited credentials managed in the ctradius extension. Its configuration is documented in [ct-guests](./ct-guests.md). It needs the extension installed and set up (see [ct-guests Setup](./ct-guests.md#setup)).

**The generated `config.json` enables both modules.** If you don't use guests, remove `"ct-guests"` from `modules` and delete the `ct-guests` block. Without the extension the guest refresh fails at every run (e.g. `Refresh of module ct-guests failed: ct-guests: GET /custommodules/ctradius: module not found`), and `ct-radius-refresh` turns unhealthy (see [Is the refresh working?](#is-the-refresh-working-healthcheck)).

`ct-groups` comes first in `modules`, so a username known to it never reaches `ct-guests`. ct-groups knows only members of the configured groups (`wifiAccessGroups` and the groups in `vlanMapping`); a guest with the same username as such a member can't log in. Keep the guest username prefix of the extension's settings, so guest names don't collide with ChurchTools usernames (see [ct-guests](./ct-guests.md#usernames)).







## Configure your RADIUS clients

Add your WiFi access points and/or controller devices to the `clients.conf` file inside the folder you created. Each access point or network controller must be defined with its IP address in your network and an individual shared secret; the template holds one placeholder block:

```bash
client access-point-1 {
    ipaddr = 192.168.1.10
    secret = testing123
}
```

Replace `testing123` with a long random secret for each client (see [Keep secrets out of logs and files](#keep-secrets-out-of-logs-and-files)). You can also define IP address ranges. For further details, see the [FreeRADIUS 3.2 `clients.conf` documentation](https://github.com/FreeRADIUS/freeradius-server/blob/v3.2.x/raddb/clients.conf).

If logins from an access point time out, look in `radius.log` (in the container's folder; readable with `sudo`) for `Ignoring request to auth address ... from unknown client <IP> ...`. FreeRADIUS drops requests from addresses it doesn't know without an answer: put that IP into `clients.conf` and restart the server (`sudo docker compose restart ct-radius-server`). Behind NAT or a controller this is often another address than the access point's own.



## Add credentials

Credentials are stored in environment variables of your Docker container. These variables are defined in the `.env` file inside your container’s folder. `.env` is the name Docker Compose reads by default; as its name starts with a dot, `ls` shows it only with `ls -a`.

Open the `.env` file and insert the following:

```bash
CT_RADIUS_PRIVATE_SERVER_KEY_PWD="KEY_TO_YOUR_SERVER.PEM_FILE"

CT_SERVER_URL="https://your.church.tools"
CT_API_TOKEN="secure-api-token-for-your-churchtools-ct-radius-user"

CT_GROUPS_PRIVATE_DECRYPTION_KEY_PWD="password-for-your-private-decryption-key-from-ct-pass-store-extension"
CT_GROUPS_MACHINE_CLIENT_KEY_PWD="password-for-your-machine-client-key-created-by-keygen"
```

Explanation of each variable:
- **CT_RADIUS_PRIVATE_SERVER_KEY_PWD** → Password protecting your server's private key (`server.key`; the placeholder's name is historical).  
- **CT_SERVER_URL** → URL of your ChurchTools instance. Its TLS certificate must be publicly trusted; a certificate from your own CA is not supported ([issue #1](https://github.com/lub90/ct-radius/issues/1)).  
- **CT_API_TOKEN** → [Login token](https://forum.church.tools/topic/9496/wie-kann-ich-einen-login-token-erstellen) of your previously created ct-radius user in ChurchTools.  
- **CT_GROUPS_PRIVATE_DECRYPTION_KEY_PWD** → Password for the `decryption.pem` file from ct-pass-store, used to decrypt secondary passwords.  
- **CT_GROUPS_MACHINE_CLIENT_KEY_PWD** → Passphrase of the `machine-client.pem` file created by `keygen`, used to sign requests to the ct-pass-store backend.

`ct-radius-server` gets the whole file. `ct-radius-refresh` gets only `CT_SERVER_URL` and `CT_API_TOKEN` (see `docker-compose.yml`): loading the lists needs no key and no passphrase. If one of these two is missing or empty, `docker compose up` stops with `set CT_SERVER_URL in .env` (or `CT_API_TOKEN`).

**A value with a `$` belongs in single quotes**, e.g. `CT_GROUPS_MACHINE_CLIENT_KEY_PWD='abc$def'`. Docker Compose reads `$def` in an unquoted or double-quoted value as a variable and silently drops it (only a warning `The "def" variable is not set` shows), while ct-radius itself reads the value with the `$`; the two would then disagree. A value in single quotes must not contain a single quote itself; choose another passphrase then.



## Update file access rights

ct-radius will access your files (certificates, configs, logs) from within its Docker container. To prevent security issues while still enabling access for the Docker user, run `set-permissions.sh` from inside the `./setup` directory. This script will configure the file permissions correctly:

```bash
cd setup
./set-permissions.sh
# 📂 Enter the path where the files are located: <your container's folder>
```

At the end it shows the log rotation and asks whether to install it: answer `y` (see [Rotate the log files](#rotate-the-log-files)).

The script calls `sudo` for `chown` and `chmod`, and to install the log rotation. Afterwards your own user can read `.env`, `clients.conf` and the logs only with `sudo`.



## Keep secrets out of logs and files

ct-radius never writes a password, a token or a key passphrase into its logs (see [the leak sweep](./security/leak-sweep.md)). Some settings of your own installation can still put them there:

- **Never run FreeRADIUS with `-X` (or `-x`, `-xx`) or with `auth_goodpass = yes` / `auth_badpass = yes` in production: it logs passwords.** Debug output shows the cleartext password ct-radius hands to FreeRADIUS for every login, ct-radius' own error output and FreeRADIUS' configuration. The image runs `freeradius -f` with the package's log settings, which log no password. If you must debug, use a test account, and delete the output afterwards. Don't add `linelog` or `detail` to the `authorize`, `authenticate` or `post-auth` sections either.
- **Replace every `testing123` in `clients.conf`** with a long random secret, one per client. The example value is public.
- **Put secrets only into `.env`**, never on a command line (`docker run -e NAME=value`, shell history, `ps`). `generate-necessary-files.sh` creates `.env` and `clients.conf` readable by you only; `set-permissions.sh` then gives the container's group read access.
- **Anyone who can run `docker` can read every secret** (`docker inspect` shows the variables from `.env`). Give Docker access to administrators only.
- **The guest snapshot holds the guest passwords in cleartext** (`/ct-radius/cache/guest-cache.sqlite` in the `ct-radius-cache` volume), as ChurchTools does. ct-radius keeps it readable by its owner only; don't copy it into backups or elsewhere.
- **Run ct-radius commands in the container as the service user: `sudo docker compose exec -u 65998:65998 ...`, or let the `ct-radius-refresh` service create the snapshots.** The snapshot files are readable by their owner only, and logins run as uid 65998. A command run as root (without `-u`) hands a snapshot file it creates to the owner of the cache directory, so logins keep working, but other files it creates there would belong to root. For a manual refresh use `refresh-now.sh` (next section), which runs in `ct-radius-refresh` as the service user.



## Start your Docker container

Inside your container's folder you will find a `docker-compose.yml` file. Navigate into the folder and start the container. Use `sudo`: after `set-permissions.sh`, `.env` is readable by root and the container's group only, and `docker compose` reads it as the user who runs it, so without `sudo` every `docker compose` command in this folder fails with "permission denied", even for members of the `docker` group:

```bash
sudo docker compose up -d
```

The containers are named `ct-radius-server` and `ct-radius-refresh`. To give them other names, for example for a second installation on the same host (which then also needs other host ports than 1812-1813 and a folder name of its own, because Compose names the project and the cache volume after the folder; or set `COMPOSE_PROJECT_NAME` in `.env`), add these lines to `.env`, each on its own line:

```bash
CT_RADIUS_SERVER_CONTAINER=ct-radius-server-test
CT_RADIUS_REFRESH_CONTAINER=ct-radius-refresh-test
```

At start, `ct-radius-server` checks once that the keys load with their passphrases (no network call) and writes one line to its container log. See it with `sudo docker compose logs ct-radius-server`:

- `ct-radius check: OK, the keys and passphrases for member logins load`
- `ct-radius check failed: ...`, naming the missing variable or the key that does not load. FreeRADIUS starts anyway, so guest logins keep working, but member logins are rejected (each with an error line in `authorize.log`) until you fix `.env` or the key files and run `sudo docker compose up -d --force-recreate ct-radius-server`.
- `ct-radius check failed: the log file /ct-radius/authorize.log can't be written ...`: logins still work, but `authorize.log` gets no lines. Usually the file is missing or has the wrong permissions, e.g. after a log rotation: run `setup/set-permissions.sh` again (see [Update file access rights](#update-file-access-rights)), then `sudo docker compose up -d --force-recreate ct-radius-server`.

Commands in this documentation use `sudo docker compose exec <service> ...` with the service names `ct-radius-server` and `ct-radius-refresh`, so they work with any container names when run in this folder.

Adjust the network settings or other settings for your container if necessary to fit your environment. Yet, the given configuration should already work.

### Load ChurchTools changes at once (`refresh-now.sh`)

The `ct-radius-refresh` service loads the people, their groups and the guests from ChurchTools every 15 minutes. A login never loads ChurchTools for a username it doesn't know (anyone in reach of your WiFi can send any username), so a new person or guest, a changed username or a new guest password reaches the WiFi with the next run of the service. To load everything at once, run in the container's folder:

```bash
sudo ./refresh-now.sh
```

It runs the service's refresh command in `ct-radius-refresh` (as the service user) and prints its messages; a refresh that is already running is waited for. Exit code 0 means every module's list was loaded. `generate-necessary-files.sh` copies the script into the folder; for an existing folder copy `setup/refresh-now.sh` there yourself.

This loads what is new. What FreeRADIUS answered in the last 15 minutes stays in its memory, so a removed person or an old password can still work for that long: see the next section.

### Lock someone out at once

After a lost device, a leaked password or a person who must no longer get in. Do all steps, in this order; without them it takes [up to about 4.5 hours](./ct-groups.md#how-long-changes-take).

1. **Take the access away** in ChurchTools:
   - a member: remove the person from every group in `wifiAccessGroups` and `vlanMapping`. If only the password leaked, set a new one in ct-pass-store instead.
   - a WiFi manager or an admin of the extension: also follow [Removing a WiFi manager](./ct-guests.md#removing-a-wifi-manager), steps 1 to 3, before you go on: they know guests' passwords.
   - a guest: delete the guest in the extension, or give the guest a new password.
2. **Load the lists:** `sudo ./refresh-now.sh` in the container's folder. It must report `succeeded` for every module; if it fails, the old list still lets the person in. If it says `Another process refreshed ... meanwhile`, run it again: that refresh may have started before step 1.
3. **Drop the cached answers:** `sudo docker compose restart ct-radius-server`. Only after step 2: a login in between would be cached again. For a few seconds nobody can log in; connected devices aren't affected.
4. **Disconnect the device** in your access point's management. Until then it stays online, up to `sessionTimeoutSeconds` (4 hours by default). Check that it doesn't come back: some access points let a device rejoin for a while without asking the RADIUS server. If it does, block the device there.

If ChurchTools can't be reached, step 2 fails. Then block the device in the access point's management, or stop all logins with `sudo docker compose stop ct-radius-server` until ChurchTools is back.


### Is the refresh working? (healthcheck)

Known people keep getting in from the last loaded lists even when the refresh fails, so a failing refresh shows up only when a new person, a changed username or a guest change doesn't work. Docker's healthcheck of `ct-radius-refresh` makes it visible earlier. Check it in the container's folder:

```bash
sudo docker compose ps
```

The `STATUS` of `ct-radius-refresh` ends in:

- `(health: starting)`: after a start, until the first check passes. Failed checks in the first 5 minutes don't count, so a list that is still loading doesn't make the service unhealthy.
- `(healthy)`: every module's list was loaded at most 45 minutes ago, for the current `config.json`.
- `(unhealthy)`: a module's list is missing, was loaded for another config (e.g. you changed the groups in `config.json`), or is older than 45 minutes: no refresh succeeded for that long (the service refreshes every 15 minutes, so about three refreshes in a row failed). Logins still use the old lists.

The check runs every 5 minutes and never contacts ChurchTools. If the service is unhealthy:

1. Look for the reason: `sudo docker compose logs --tail 50 ct-radius-refresh` shows `Refresh of module ct-groups failed: <reason>` (for example ChurchTools answered 401 because the login token was revoked or a right is missing, see "Create API user in ChurchTools").
2. Fix the cause, then load the lists at once with `sudo ./refresh-now.sh` (see above). The status turns `healthy` at the next check, within 5 minutes.

To run the check by hand (prints one line per module):

```bash
sudo docker compose exec -u 65998:65998 ct-radius-refresh node /ct-radius/dist/index.js health --config /ct-radius/config.json
```

Docker only reports the status; it doesn't restart the service or notify anyone. A monitoring tool that reads Docker's health status (for example Uptime Kuma, Portainer or a `docker inspect` script) can alert you; notifications by ct-radius itself are planned ([issue #4](https://github.com/lub90/ct-radius/issues/4)).

### See who logged in

`radius.log` in the container's folder (read it with `sudo`) has one line for every login with its final result, also for logins from FreeRADIUS' answer cache:

```
Sun Dec 27 19:30:01 2026 : Auth: Login accepted: device 02-00-00-00-00-01, access point 192.0.2.10 (02-00-00-00-00-AA:Church), user 'anna'
Sun Dec 27 19:30:09 2026 : Auth: Login rejected (wrong password): device 02-00-00-00-00-02, access point 192.0.2.10 (02-00-00-00-00-AA:Church), user 'ben'
```

The device and the name behind the access point's address are what the access point sends (`Calling-Station-Id`, `Called-Station-Id`). In these and in the username, every character that isn't a letter, a digit, a space or one of `@ . - _ : /` is written as `=XX` (its code), so a device can't fake a line. A script that evaluates the file must compare from the start of the line, because a username can still contain words like `Login accepted`. The reasons for a reject:

| Reason | Meaning |
| --- | --- |
| `wrong password` | the username is known, the password doesn't match |
| `pause after too many failed logins` | see [Limits of failed logins](#limits-of-failed-logins) |
| `refused by ct-radius, see authorize.log` | e.g. an unknown username, an expired guest or a VLAN that isn't allowed |
| `ct-radius failed, see authorize.log` | a technical failure, e.g. the ct-pass-store backend can't be reached |
| `the guest's end date has passed` | the guest expired just now |
| `malformed username` | FreeRADIUS refuses the name before ct-radius runs, e.g. because of a space |
| `ended before the password check, ...` | usually the device doesn't trust the server certificate; the user is the outer name, often `anonymous` |

`authorize.log` has ct-radius' own lines. ct-radius never learns whether the password was right and doesn't run for a login from the cache, so use it only for the details of a refused login. Both files name persons and their devices: keep them only as long as you need them.

### Rotate the log files

`radius.log` (FreeRADIUS, with one line per login) and `authorize.log` (ct-radius) grow without limit until `logrotate` on the host rotates them. `generate-necessary-files.sh` creates `logrotate.conf` for your folder, and `set-permissions.sh` shows it and asks whether to install it as `/etc/logrotate.d/ct-radius`. Answer `y`.

**Recommended: keep the logs for 30 days**, as the file does (`rotate 30`). The logs name persons, their devices and login times, so keep them only as long as you need them to look into problems, and follow the data protection rules of your church; 7 or 14 days are fine too. To change it, edit the number after `rotate` in your folder's `logrotate.conf` and install the file again:

```bash
sudo install -o root -g root -m 644 logrotate.conf /etc/logrotate.d/ct-radius
```

After lowering the number, delete the older copies once, because logrotate no longer touches them. In your folder, for 7 days:

```bash
sudo find . -maxdepth 1 \( -name 'radius.log.*' -o -name 'authorize.log.*' \) -mtime +7 -delete
```

Backups of the folder keep the logs longer; leave `*.log*` out of them or delete them as early.

**Existing installation:** run `generate-necessary-files.sh` for your folder again (it only adds missing files, here `logrotate.conf`), then `set-permissions.sh`. If you already have an own `/etc/logrotate.d/ct-radius`, the script doesn't change it and prints the command that replaces it. Remove other rotations of the same files: logrotate refuses a file that is named twice. For a second installation on the same host, install its file under another name. After moving the folder, delete `logrotate.conf` and `/etc/logrotate.d/ct-radius` and run both scripts again, because the file names the logs with their full path.

**Check it after two days:** `radius.log.1` must be in your folder (`sudo ls -l`). The first run only notes the date (a log that is already over 50 MB is rotated at once), and it shows no error even if the folder can't be rotated. If the file is missing, `systemctl status logrotate.service` and `sudo journalctl -u logrotate` may name the reason. On Debian and Ubuntu the logrotate service can't write below `/etc`, `/usr` and `/boot` and doesn't see `/tmp` and `/var/tmp`, so don't put your folder there.

How it works:

- Every day each log is copied to `radius.log.1` and then emptied in place (`copytruncate`), older copies move on and are compressed, and the oldest is deleted. A rotation that renames the file would leave the container writing into the renamed file, because the bind mount points to the file, not to its name. Lines written between the copy and the emptying are lost.
- Every login attempt adds a line, also one without a valid name, so a log over 50 MB (`maxsize`) is rotated earlier. That only works as often as logrotate runs (once a day by default); if someone floods the log, let it run hourly: `sudo systemctl edit logrotate.timer`, add the three lines `[Timer]`, `OnCalendar=` and `OnCalendar=hourly`. More rotations also mean that the 30 copies cover fewer days.

Accounting writes no log files (FreeRADIUS answers the access points' Accounting-Requests without storing them).




## Integrate the radius server with your network

Integration of ct-radius into your existing infrastructure depends on the hardware vendor and the management interface of your access points or switches. In general, you will configure your devices to use the ct-radius Docker container as their RADIUS authentication server, providing the IP address of the host machine running ct-radius and the shared secret defined in your configuration.

- 📡 **Ubiquiti hardware**  
  For Ubiquiti UniFi or related devices, you can follow the [official Ubiquiti tutorial](https://help.ui.com/hc/en-us/articles/360015268353-Configuring-a-RADIUS-Server-in-UniFi) on setting up WPA Enterprise with RADIUS.

### Session length

Every accept carries `Session-Timeout` (4 hours by default, `sessionTimeoutSeconds` in `config.json`) and `Termination-Action = RADIUS-Request`. When the time is up, the access point has the device log in again in the background; the user notices nothing if the login still succeeds. This way a removed person, a deleted guest or a changed VLAN reaches devices that stay connected. A guest never gets more than the time until the end date.

Two things to check on your access points or switches:

- **They have to follow the RADIUS attribute.** Many do so by default; on some it is an option of the WLAN or port (often called "session timeout", "reauthentication" or "AAA override"). If the hardware ignores it, set a reauthentication interval there.
- **Test it once**: set `sessionTimeoutSeconds` to `900`, connect a device and look for a second login of it in the access point's log (or event list) after 15 minutes, or for its second line in `radius.log` (see [See who logged in](#see-who-logged-in)).

A shorter time takes effect sooner but costs more logins, and **while the ct-pass-store backend is down, a member whose session ends can't log in again**. `0` sends no limit (only guests with an end date get one).

### Limits of failed logins

FreeRADIUS counts failed logins and pauses them before ct-radius runs:

| Counted | Limit | Pause |
| --- | --- | --- |
| one device with one username | 5 failed logins | 5 minutes |
| one username over all devices | 20 failed logins | 5 minutes, but devices that logged in with this username in the last 24 hours still get in |

- Wrong passwords and names ct-radius rejects count; technical failures (ChurchTools or the ct-pass-store backend down) don't. All spellings of a username count together.
- The pause starts with the last counted failure. A login during the pause is rejected, also with the right password, and doesn't extend it. A successful login clears the device's count.
- **After a password change**, a device that still has the old password stored reaches the limit quickly. Once the new password is entered there, it can take up to 5 minutes until the device gets in.
- The device is the `Calling-Station-Id` the access point sends. If yours sends none, only the limit per username applies, for all devices. The ID isn't proof of a device: someone nearby can send another device's ID, so a pause doesn't always mean that the owner typed a wrong password.
- `radius.log` names the pause for each login it rejects (see [See who logged in](#see-who-logged-in)). Wait 5 minutes or restart `ct-radius-server`.
- The counters are in memory: a restart of `ct-radius-server` clears them. The values are fixed (`freeradius-configs/ct_login_limits`).

FreeRADIUS handles at most 8 requests at a time; more wait. While the ct-pass-store backend doesn't answer, member logins hold a place for about 3 seconds each, so other logins can be slow, too. `docker-compose.yml` limits `ct-radius-server` to 1 GB of memory and 300 processes. If you keep your own `docker-compose.yml`, copy `mem_limit` and `pids_limit` over.

*More hardware vendors will be added in the near future as soon as we have verified, working tutorials...*