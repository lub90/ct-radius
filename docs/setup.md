# Setup of ct-radius

## Prerequisites

- 📡 **Network hardware with WPA Enterprise support**  
  Your access points and switches must support WPA Enterprise authentication. Please consult the manuals from your hardware vendor to confirm compatibility.

- 🔐 **ChurchTools ct-pass-store extension**  
  ct-radius relies on the [ct-pass-store extension](https://github.com/lub90/ct-pass-store) for managing secondary passwords. If you are not already using it, install this extension in your ChurchTools instance. Further information and installation instructions can be found in the [ct-pass-store README](https://github.com/lub90/ct-pass-store/blob/main/README.md).

- 🐳 **Server to run the Docker container**  
  You need a machine to host the ct-radius Docker container. We strongly recommend running it on a local server within your network for in-house deployment. Resource requirements are minimal — small home servers (e.g., Raspberry Pi) have proven sufficient in our experience. The project is security-wise not designed to run on a publicly available domain.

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

ct-radius no longer reads passwords directly from ChurchTools and there is no fallback to the old way, so ct-pass-store and ct-radius must be switched together. Do it in this order:

1. Deploy the new ct-pass-store backend and run the extension's migration.
2. Update ct-radius: pull the new version and rebuild the Docker image (see "Building the docker container"). The new image is needed for `keygen`.
3. Add `CT_GROUPS_MACHINE_CLIENT_KEY_PWD` (the passphrase for the new machine client key) to your existing `.env` (called `var.env` before 2026-12, see [below](#upgrading-to-env-and-the-service-user-65998)).
4. Run `keygen` and register the client in ct-pass-store (see below).
5. Add the new mount line `./machine-client.pem:/ct-radius/machine-client.pem` to the volumes of your existing `docker-compose.yml` (or copy the new `docker-compose.yml` from the repository). `generate-necessary-files.sh` never overwrites existing files, so an existing folder keeps its old `docker-compose.yml`. Without the mount, every login is rejected with "Machine key file ... cannot be read".
6. Set `backendUrl`, `machineClientId` and `pathToMachineClientKey` in ct-radius' `config.json`.
7. Run `set-permissions.sh` (from the `./setup` directory) so that the container can read `machine-client.pem`.
8. Recreate the container with the new image and configs: `sudo docker compose up -d --force-recreate`.

For a fresh installation the normal flow below (generate the files, build the image, add the credentials including `CT_GROUPS_MACHINE_CLIENT_KEY_PWD`, run `keygen`, configure, set permissions, start) covers the same steps; the generated `docker-compose.yml` already contains the mount.

An old `config.json` without the new fields makes ct-radius fail at startup with a message naming the missing fields.

Three things must be right for ct-radius to reach the backend and for the backend to accept ct-radius:

- **`backendUrl`** in ct-radius' `config.json` must be exactly the `backendUrl` set in ct-pass-store's settings (a trailing slash is removed automatically).
- **Clocks must be in sync** (NTP) on the ct-radius host and the backend host. The backend only accepts tokens whose timestamps are within about 30 seconds of its own clock.
- **The backend needs a publicly trusted TLS certificate** (e.g. Let's Encrypt). A certificate from your own CA is not supported: the refresh may work, but every login that needs the backend fails with "unable to verify the first certificate" ([issue #1](https://github.com/lub90/ct-radius/issues/1)). The same holds for ChurchTools (`CT_SERVER_URL`).



## Upgrading from an earlier version

### Upgrading to `.env` and the service user 65998

Since 2026-12 the secrets file is called `.env` (before: `var.env`), and the container's service user `freerad` has uid and gid 65998 (before: 998, which on Ubuntu hosts is the group `systemd-network`). Run steps 1, 3, 4 and 6 in your container's folder, steps 2 and 5 in the cloned repository:

1. Stop the containers and remove the cache volume, whose files belong to the old uid: `sudo docker compose down -v`. The first refresh rebuilds it.
2. Pull the new version and rebuild the image (see "Building the docker container").
3. Rename the secrets file: `sudo mv var.env .env`.
4. Change the names and the user in your `docker-compose.yml` (or copy the new `setup/docker-compose.yml`): `sudo sed -i -e 's#var\.env#.env#g' -e 's#"998:998"#"65998:65998"#' docker-compose.yml`. The `sed` keeps your container names as they are; to set them in `.env` (see [Start your Docker container](#start-your-docker-container)), copy the new file instead (and carry over your own changes).
5. Run `set-permissions.sh` (from the `./setup` directory). It gives group 65998 access and warns if a `var.env` is still there or if the host has a group of its own with id 65998.
6. Start everything: `sudo docker compose up -d`.

If you skipped step 1, `sudo docker compose logs ct-radius-refresh` shows `Refresh of module ct-groups failed: SQLITE_CANTOPEN: unable to open database file`, and logins are rejected. Run `sudo docker compose down -v` and `sudo docker compose up -d`.

Use `-u 65998:65998` instead of `-u 998:998` for commands in the container from now on. If your installation predates the refresh service, do the steps of the next section first.

### Upgrading to the refresh service (`ct-radius-refresh`)

Earlier versions loaded group data on demand. Now a second service, `ct-radius-refresh`, loads usernames, group assignments and guests every 15 minutes (see [How long changes take](./ct-groups.md#how-long-changes-take)). To upgrade an existing installation:

1. Pull the new version and rebuild the image (see "Building the docker container"). The old `ct-radius-base` image is no longer used after the rebuild; remove it, if present, with `docker image rm ct-radius-base` (`docker image prune` removes the dangling layers of the old `ct-radius-server`).
2. Add the `ct-radius-refresh` service and the `ct-radius-cache` volume to your existing `docker-compose.yml`, including the `ct-radius-cache:/ct-radius/cache` mount in `ct-radius-server` (or copy the new `docker-compose.yml` from the repository). `generate-necessary-files.sh` never overwrites existing files. If you edit the file by hand, these are the parts to add (as in `setup/docker-compose.yml`; `$$` is compose's way of writing the shell's `$`):

   ```yaml
   services:
     ct-radius-server:
       # ... your existing settings ...
       volumes:
         # ... your existing mounts ...
         - 'ct-radius-cache:/ct-radius/cache'

     ct-radius-refresh:
       container_name: ${CT_RADIUS_REFRESH_CONTAINER:-ct-radius-refresh}
       image: ct-radius-server:latest
       user: "65998:65998"
       env_file:
         - './.env'
       volumes:
         - './config.json:/ct-radius/config.json'
         - './machine-client.pem:/ct-radius/machine-client.pem'
         - './.env:/ct-radius/.env'
         - 'ct-radius-cache:/ct-radius/cache'
       restart: unless-stopped
       entrypoint: ["/bin/sh", "-c", "trap 'kill $$pid 2>/dev/null; exit 0' TERM INT; while true; do node /ct-radius/dist/index.js refresh --config /ct-radius/config.json --env /ct-radius/.env & pid=$$!; wait $$pid; sleep 900 & pid=$$!; wait $$pid; done"]

   volumes:
     ct-radius-cache: {}
   ```
3. **Move the cache paths in your `config.json` to `/ct-radius/cache/...`** (e.g. `/ct-radius/cache/groups-cache.sqlite` for `pathToCacheFile` and `/ct-radius/cache/guest-cache.sqlite` for `cachePath`) and remove `cacheTimeout` (and `unknownNameSeconds`, if present) from `ct-groups` and `ct-guests`. **If the paths stay at the old locations, the refresh service writes its lists where FreeRADIUS never reads them, and logins fall back to slow reloads** (the refresh service logs a warning for a cache path outside `/ct-radius/cache/`). The two modules need different files; the refresh service refuses to run if both use the same one. Old cache files may be deleted; the first refresh rebuilds everything. As long as `cacheTimeout` is still in the config, every login and every refresh logs the warning `ct-groups: 'cacheTimeout' is no longer used and can be removed from the config` (and the same for `ct-guests`); it does no harm, but it fills the logs.
4. Make sure the ct-radius ChurchTools account can read the configured groups and their members (see "Create API user in ChurchTools"). It needs rights on the ctradius extension only if you use guests.
5. If ct-guests has `vlansRequired: true`, make sure `allowedVlans` lists your guest VLANs (the default is an empty list). Otherwise ct-radius refuses to start, so member logins fail too, not just guest logins (see [VLAN rules and checks](./ct-guests.md#vlan-rules-and-checks)).
6. Start everything: `sudo docker compose up -d`.
7. Check `sudo docker compose logs ct-radius-refresh`: every 15 minutes it should show one line per module with the message `Refresh of module ct-groups succeeded.` and `Refresh of module ct-guests succeeded.` (level `INFO`). A failure looks like `Refresh of module ct-groups failed: <reason>` (level `ERROR`), for example `ct-groups: GET /groups/71/members: ChurchTools answered 403 (<ChurchTools' message>)` when the account can't read a group; the old list stays in use until a refresh succeeds. The authorize log should no longer show reloads for known users. To refresh by hand, run the command as the service user (`sudo docker compose exec -u 65998:65998 ...`, see [Keep secrets out of logs and files](#keep-secrets-out-of-logs-and-files)).


### Upgrading to the healthcheck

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

The script builds one image, `ct-radius-server:latest`, for the architecture of the machine (amd64 or arm64). On a Raspberry Pi the first build takes several minutes. It needs internet access (Ubuntu packages, the Node image, npm and the ct-utils git dependency).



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

ct-radius identifies itself to the ct-pass-store backend with an Ed25519 key. This key is separate from the decryption key. Create it once with the `keygen` command, before the first start of the container. The Docker image must already be built (see "Building the docker container" above). Run the command in the folder you created for your Docker container. Its `.env` must contain `CT_GROUPS_MACHINE_CLIENT_KEY_PWD`, the passphrase of the new key (the file is explained under [Add credentials](#add-credentials)). Set it to a new long random value first: the value from the template is public, and `keygen` doesn't refuse it.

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

### Basic ct-radius section

As shown above, the core ct-radius configuration only requires a few essential settings:

- **allowRequestedVlan**: Enables users to request a specific VLAN by appending it to their username.
- **vlanSeparator**: Defines the character used to separate the username from the requested VLAN. For example, `username#110` requests VLAN `110` for user `username`. This setting is only relevant when `allowRequestedVlan` is `true`.
- **modules**: A list of active modules. Each module is responsible for validating a username, optionally assigning a VLAN ID, and providing the cleartext password required for the MSCHAPv2 challenge–response mechanism.  
  If a module does not recognize a username, the request is passed to the next module in the list. If no module can handle the username, the authentication request is rejected. Modules are evaluated in the order they appear in this array.

### Modules section

Most of the detailed configuration happens within the module definitions. Modules determine how users are authenticated, how VLANs are assigned, and how passwords are retrieved. Each module has its own configuration block inside `config.json`, placed after the basic ct-radius settings. It starts with the name of the module. Only modules listed in the `modules` array must be configured.

Currently, the following modules are available:

- **`ct-groups`**: Grants WiFi access and optionally assigns VLAN IDs based on ChurchTools group membership. Its configuration is documented in [ct-groups](./ct-groups.md).
- **`ct-guests`**: Guest access with time-limited credentials managed in the ctradius extension. Its configuration is documented in [ct-guests](./ct-guests.md). The generated `config.json` enables both modules; remove `ct-guests` from `modules` (and its block) if you don't use guests.







## Configure your RADIUS clients

Add your WiFi access points and/or controller devices to the `clients.conf` file inside the folder you created. Each access point or network controller must be defined with its IP address in your network and an individual shared secret; the template holds one placeholder block:

```bash
client access-point-1 {
    ipaddr = 192.168.1.10
    secret = testing123
}
```

Replace `testing123` with a long random secret for each client (see [Keep secrets out of logs and files](#keep-secrets-out-of-logs-and-files)). You can also define IP address ranges. For further details, see the [FreeRADIUS clients.conf documentation](https://www.freeradius.org/documentation/freeradius-server/4.0~alpha1/raddb/clients.conf.html). 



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
- **CT_RADIUS_PRIVATE_SERVER_KEY_PWD** → Password protecting your server’s certificate file (`server.pem`).  
- **CT_SERVER_URL** → URL of your ChurchTools instance. Its TLS certificate must be publicly trusted; a certificate from your own CA is not supported ([issue #1](https://github.com/lub90/ct-radius/issues/1)).  
- **CT_API_TOKEN** → [Login token](https://forum.church.tools/topic/9496/wie-kann-ich-einen-login-token-erstellen) of your previously created ct-radius user in ChurchTools.  
- **CT_GROUPS_PRIVATE_DECRYPTION_KEY_PWD** → Password for the `decryption.pem` file from ct-pass-store, used to decrypt secondary passwords.  
- **CT_GROUPS_MACHINE_CLIENT_KEY_PWD** → Passphrase of the `machine-client.pem` file created by `keygen`, used to sign requests to the ct-pass-store backend.



## Update file access rights

ct-radius will access your files (certificates, configs, logs) from within its Docker container. To prevent security issues while still enabling access for the Docker user, run `set-permissions.sh` from inside the `./setup` directory. This script will configure the file permissions correctly:

```bash
cd setup
./set-permissions.sh
# 📂 Enter the path where the files are located: <your container's folder>
```

The script calls `sudo` for `chown` and `chmod`. Afterwards your own user can read `.env`, `clients.conf` and the logs only with `sudo`.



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

Commands in this documentation use `sudo docker compose exec <service> ...` with the service names `ct-radius-server` and `ct-radius-refresh`, so they work with any container names when run in this folder.

Adjust the network settings or other settings for your container if necessary to fit your environment. Yet, the given configuration should already work.

### Load ChurchTools changes at once (`refresh-now.sh`)

The `ct-radius-refresh` service loads the people, their groups and the guests from ChurchTools every 15 minutes. A login never loads ChurchTools for a username it doesn't know (anyone in reach of your WiFi can send any username), so a new person or guest, a changed username or a changed guest password reaches the WiFi with the next run of the service. To load everything at once, run in the container's folder:

```bash
sudo ./refresh-now.sh
```

It runs the service's refresh command in `ct-radius-refresh` (as the service user) and prints its messages; a refresh that is already running is waited for. Exit code 0 means every module's list was loaded. `generate-necessary-files.sh` copies the script into the folder; for an existing folder copy `setup/refresh-now.sh` there yourself.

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
sudo docker compose exec -u 65998:65998 ct-radius-refresh node /ct-radius/dist/index.js health --config /ct-radius/config.json --env /ct-radius/.env
```

Docker only reports the status; it doesn't restart the service or notify anyone. A monitoring tool that reads Docker's health status (for example Uptime Kuma, Portainer or a `docker inspect` script) can alert you; notifications by ct-radius itself are planned ([issue #4](https://github.com/lub90/ct-radius/issues/4)).




## Integrate the radius server with your network

Integration of ct-radius into your existing infrastructure depends on the hardware vendor and the management interface of your access points or switches. In general, you will configure your devices to use the ct-radius Docker container as their RADIUS authentication server, providing the IP address of the host machine running ct-radius and the shared secret defined in your configuration.

- 📡 **Ubiquiti hardware**  
  For Ubiquiti UniFi or related devices, you can follow the [official Ubiquiti tutorial](https://help.ui.com/hc/en-us/articles/360015268353-Configuring-a-RADIUS-Server-in-UniFi) on setting up WPA Enterprise with RADIUS.

*More hardware vendors will be added in the near future as soon as we have verified, working tutorials...*