# Leak sweep: server, backend client, shipped configs and scripts, extension

Where can a secret leave ct-radius? This page lists every pair of secret and sink that the server code, the
ct-pass-store backend client, `keygen`, the shipped FreeRADIUS configs, the Docker files, the compose file and the
setup scripts and the extension can produce, how each pair was checked, and the guard that keeps it that way. The
extension's pairs are the last block of the table. No secret value is written here; the guards use invented sentinel values only.

Guards that run the code (`typescript/tests/guards/leakSweep.test.ts`, one `it` per row marked "possible") use the
real code path against the HTTPS fakes in `typescript/tests/fakes/` and check every rendering of the result (error
message, `JSON.stringify`, `util.inspect`, pino's serializer and line, console output, the RADIUS answer) for the
sentinel, `Login <sentinel>`, `Bearer <sentinel>` and a header named `Authorization`
(`typescript/tests/helpers/leakCheck.ts`). Config and script findings are guarded by a static check in the same file
(`switch on no password logging`) or by the e2e secret-in-log guard in `freeradius-configs/tests/run-eap-tests.sh`
(`--real`), as the last column says. The extension's guards are `extension/tests/guards/leakSweep.test.ts` (the client and
the store against a local HTTP server that fails the writes) and `leakSweep.views.test.ts` (the real views on top of it).

Result values: **no leak** (checked, nothing found), **by design** (the secret must go there, and only there),
**finding, fixed** (a real leak, fixed in the shipped file), **operator** (a setting of the operator's own
installation: a warning in [docs/setup.md](../setup.md#keep-secrets-out-of-logs-and-files)), **reported** (in
ct-utils or ct-pass-store: reported to the owner, not fixed here).

## Secrets

ChurchTools login token (`CT_API_TOKEN`); machine client private key and its passphrase
(`CT_GROUPS_MACHINE_CLIENT_KEY_PWD`); backend machine token (EdDSA JWT, `Authorization: Bearer`); user passwords
(cleartext after decryption) and their NT hashes; the decryption key passphrase
(`CT_GROUPS_PRIVATE_DECRYPTION_KEY_PWD`); guest passwords; RADIUS shared secrets (`clients.conf`); TLS private key and
its passphrase (`CT_RADIUS_PRIVATE_SERVER_KEY_PWD`); the contract credentials (developer only).

## Sinks

pino and `console` (stdout is FreeRADIUS' reply channel, stderr goes to FreeRADIUS' log only in debug mode); exception
messages that reach a log or the RADIUS answer (ct-radius never sets a `Reply-Message`); the output of `refresh`
(docker logs) and `keygen`; FreeRADIUS' configuration (debug, `auth_goodpass`/`auth_badpass`, `linelog`, `detail`,
exec output); entrypoints and scripts (`set -x`, echoed variables, files written readable for others);
`setup/docker-compose.yml` and the files the setup scripts generate; files ct-radius writes at runtime.

## Table

| Secret | Sink | Checked how | Result | Fix/guard |
| --- | --- | --- | --- | --- |
| ChurchTools login token | error of a failed ChurchTools request (401, 403, 404, 500, timeout, refused) in a log, `refresh` output or console | HTTPS fake with a sentinel token, five renderings of the error | no leak: ct-utils (>= 0.1.1) removes the session headers, the request objects and the timeout's `cause` | `tests/core/churchtoolsSetup.leak.test.ts` |
| ChurchTools login token | `CtStepError` of the loaders (message and `cause`), `loggableError` in `SnapshotCache` | read the code; the step errors wrap the stripped client error | no leak: step, method, path (IDs only), status, ChurchTools' message | `tests/core/churchtoolsSetup.leak.test.ts`, `tests/core/ctStep.test.ts` |
| ChurchTools login token | the ChurchTools client's own logging (request logger with headers at DEBUG level; the token re-login, which puts the token into a query) | read `@churchtools/churchtools-client` 1.7.4 | no leak: `deactivateLogging()` sets the level to none; ct-utils sends the token as a header and never uses the client's re-login | none (library setting, set in `churchtoolsSetup.ts`) |
| ChurchTools login token | error output of a login and of the refresh job while ChurchTools is down | e2e `--real` scenarios 9 and 12, sentinel token | no leak | `run-eap-tests.sh` secret-in-log guard |
| ChurchTools login token | config errors (token in the JSON instead of the env, schema errors with the token set) | guard: nine invalid configs with sentinel secrets through `CtAuthProvider`, `authenticateUser` and `runRefresh` | no leak (Zod 4 issues carry no input values; the refusals name the key, not the value) | `leakSweep`: `config errors never print a secret value` |
| ChurchTools login token in ct-utils | `error.cause` of a timed-out request (aborted request with its config and live socket) | earlier guard | **finding, fixed upstream**: ct-utils v0.1.0 stripped `config` and `request`, not `cause` (the client wraps a timeout from 1.7.4 on); ct-utils v0.1.1 removes `cause` too | `tests/core/churchtoolsSetup.leak.test.ts` (timeout case) |
| all env secrets | the container's environment (`env_file` in the compose file: `docker inspect`, `/proc/*/environ`) | read the compose file; the container test checks that `ct-radius-refresh` has neither passphrase, no `.env` and no key (issue #5) | operator: anyone who can run `docker` can read them; `ct-radius-refresh` gets only `CT_SERVER_URL` and `CT_API_TOKEN`; the TLS key passphrase must be in the environment for FreeRADIUS' `$ENV{}` | docs/setup.md warning |
| machine key passphrase, decryption key passphrase | error of a key that can't be loaded (wrong passphrase) in the login log, console and thrown error | guard: login against the fakes with wrong sentinel passphrases | no leak (machine key: path only; decryption key: path or OpenSSL's message) | `leakSweep`: `key load errors never print a passphrase` |
| machine private key, its passphrase | `keygen` stdout and stderr, also when it refuses to overwrite | guard: `runKeygen` with a sentinel passphrase; checks the passphrase, the PEM lines and the key's private JWK part | no leak (prints path, client id, permission, public key) | `leakSweep`: `keygen output never contains the private key or passphrase` |
| machine private key | the file `keygen` writes | existing test | no leak: encrypted PKCS#8, mode 600, never overwrites | `tests/keygen.test.ts` |
| backend machine token (Bearer JWT), all passwords | backend answers 500, 401 or stalls: thrown error, pino output, console, RADIUS answer | guard: login through `authenticateUser` against the fakes; the tokens the fake backend received are the sentinels | no leak; the login is rejected within the time limit | `leakSweep`: `backend failure leaks no Bearer token` |
| backend machine token | backend unreachable (connection dropped) | e2e `--real` scenario 10 | no leak (the client builds its error from the URL and the network error's code) | `run-eap-tests.sh` secret-in-log guard |
| backend machine token | problem `title`/`detail` of the backend copied into the error | read ct-pass-store's auth middleware: fixed texts, the header is never echoed | no leak | covered by the 401 case of `backend failure leaks no Bearer token` |
| user password (cleartext) | stdout: `Cleartext-Password` in the answer to FreeRADIUS | guard: successful login against the fakes | by design: only in the answer, never in a log; no other secret in the answer | `leakSweep`: `the password reaches only the FreeRADIUS reply, never a log` |
| user password with characters that would break the answer (quote, newline) | error in the log, stdout | guard: sentinel password with `"` and a newline from the fake backend | no leak: rejected, the error doesn't quote it | `leakSweep`: `a password ct-radius cannot pass on is refused without echoing it` |
| user and guest passwords, NT hashes | FreeRADIUS' log and ct-radius' stderr in production mode (`freeradius -f`, the package's log settings) | e2e `--real`: all run files and the FreeRADIUS log searched for every sentinel and NT hash | no leak | `run-eap-tests.sh` secret-in-log guard |
| user and guest passwords, NT hashes | FreeRADIUS debug mode (`-X`, `-x`), `auth_goodpass`/`auth_badpass = yes` | FreeRADIUS behaviour: debug prints the control attributes, so the cleartext password, and ct-radius' stderr | operator | docs/setup.md warning; static guard: the Dockerfile and the compose file never start FreeRADIUS with an `x` flag and never touch `radiusd.conf` |
| user and guest passwords | shipped FreeRADIUS configs: `linelog` other than the line per login, `detail` outside accounting, `auth_goodpass`/`auth_badpass`, an xlat of a password attribute | static check of every file in `freeradius-configs/` | no leak (`detail` only in accounting; the answer cache copies attributes, no xlat) | `leakSweep`: `switch on no password logging` |
| user and guest passwords, NT hashes, MSCHAPv2 challenge and response | the line per login in `radius.log` (`ct_login_log`: result with a fixed reason, device, access point, username) | static check of the format and of everything the configs put into it; e2e `--real` and the container test search the file | no leak | `leakSweep`: `the line per login holds only the result, the device, the access point and the username`; `run-eap-tests.sh` secret-in-log guard |
| user and guest passwords | FreeRADIUS' answer cache `ct_answer_cache` | read the config | no leak: `rlm_cache_rbtree`, in memory only, 15 minutes | none |
| guest password | warning for a skipped guest value with malformed JSON | guard: values `{"username":"g1","password":"SENTINEL-pw` (unterminated) and `{"username":"g1","password":SENTINEL-pw2}` (unexpected token: V8's own message quotes the value) from the fake | no leak: the warning names the value ID only | `leakSweep`: `skipped guest value is logged by id only` |
| guest password | validation errors of a guest record (loader and `CtGuestsModule`) | read the code, Zod 4 issues checked with sentinel input | no leak: field paths only; Zod's issues carry no input values | covered by `skipped guest value is logged by id only` |
| guest password | the guest snapshot (SQLite file in the cache volume) | guard: `CtGuestsModule.refresh()` with umask 022; e2e `--real` mode check | **finding, fixed**: the file was created with mode 644 (readable by every user of the container and of the volume on the host). `SnapshotCache` now creates a missing cache file with mode 600 and tightens an existing one (SQLite gives its journal the same mode); one it can't tighten is logged; run as root it hands the file to the cache directory's owner | `leakSweep`: `the guest cache, which holds the guest passwords, is readable by its owner only`; `run-eap-tests.sh` (snapshot files must be mode `?00`) |
| RADIUS shared secrets, all env secrets | `clients.conf` and `.env` (until 2026-12: `var.env`) as `generate-necessary-files.sh` creates them (the operator fills them in before `set-permissions.sh`) | guard: the script run with umask 022 | **finding, fixed**: both were copied readable for everyone; now created with mode 600 (`set-permissions.sh` later gives the container's group read access, 640) | `leakSweep`: `generate-necessary-files.sh writes .env and clients.conf for the owner only` |
| RADIUS shared secret | the shipped example value in `setup/clients.conf` and the docs | read | operator: a public placeholder that must be replaced | docs/setup.md warning |
| all env secrets | committed `setup/env.example`, `setup/config.json`, `setup/config-reference.jsonc`, `setup/docker-compose.yml` | existing guard | no leak: placeholders only, secrets only through `env_file` | `tests/guards/configs.test.ts` |
| all env secrets | shell scripts (`setup/`, `docker/`, `scripts/`) and the compose entrypoint: tracing, echoed secret variables | static check | no leak | `leakSweep`: `switch on no password logging` |
| all secrets | output of the `health` command (stdout, stderr; Docker keeps it in the container's health log) | read the code; `tests/health.test.ts` checks the exact lines | no leak: module names, snapshot ages and states only, no value from `.env`, `config.json` or the snapshots; a config error is the same message `refresh` prints | `tests/health.test.ts` |
| all secrets | the Docker image | read the Dockerfile (`docker/Dockerfile`) | no leak: no secret is copied or passed as a build argument; keys, `.env` and `clients.conf` are mounted at runtime | none |
| TLS private key, its passphrase | `eap` (`$ENV{CT_RADIUS_PRIVATE_SERVER_KEY_PWD}`), the mounted key file | read; `set-permissions.sh` sets 640 root:freerad | no leak in production mode; FreeRADIUS' debug output shows its configuration | docs/setup.md warning (debug mode) |
| contract credentials | output of the live contract run (developer only) | existing guards | no leak; not changed here | `tests/contract/live/redact.ts`, `tests/contract/live/console-guard.ts` |
| usernames, device IDs (not a secret) | `authorize.log`, `radius.log` (one line per login), command line errors | read | accepted: a user who types the password into the username field puts it into the log, as with any RADIUS server | none |
| guest password (generated or typed) | error of a failed save: the axios error of a request that got no answer (network error, timeout) carried the request body in `config.data`; `JSON.stringify`, `util.inspect` and the console print it | guard: the real ct-utils client against a local server that drops or stalls the write; `createGuest` and `updateGuest` with a sentinel password; five renderings | **finding, fixed**: before, both the password and the `CSRF-Token` header were in the error (the views catch it and show a fixed text, but an uncaught throw or a later `console.error(e)` would have printed it). ct-utils v0.1.1's `createClient` removes body, session headers, `request`, `event` and `cause` from every failed request (first fixed in the extension's own `safeClient.ts`, removed once ct-utils had the fix); status, message and code stay | `extension/tests/guards/leakSweep.test.ts`: `never carries the guest password or the CSRF token` (401, 403, 404, 500, drop, hang), `the scrubbed error still tells what happened` |
| operator's ChurchTools session (the `CSRF-Token` header; the session cookie is the browser's and never in a script's reach) | the same error object, console | same guard | **finding, fixed** with the one above | same guards |
| operator's ChurchTools session | error of an answered failure (401, 403, 404, 500) | same guard | no leak: ct-utils maps these to its own errors with ChurchTools' message and the status | same guards |
| ChurchTools login token in ct-utils (`error.cause`) | the browser client has no login token (cookie session): `createClient` adds no `Authorization` header and no strip interceptor | read `createClient`; the XHR adapter's error has no `cause` | no leak in the browser; ct-utils v0.1.1 removes `cause` anyway | none needed |
| guest password | the page while the form shows a failed save (text, markup, address, storage, title) | guard: `GuestFormView` mounted over the failing server, sentinel typed into the password field | no leak: a fixed message (`guestForm.saveError`) | `leakSweep.views.test.ts`: `a failed save shows no password in the error message`, `a failed update of a stored guest shows no password either` |
| guest password, ChurchTools error objects | `console.*` | guard: create, update and delete failing against the server, every console method spied; static scan of `extension/src` | no leak: the extension makes no console call | `leakSweep.views.test.ts`: `no console call receives a ChurchTools error object with request data`, `the extension code has no console call, no storage and no address query` |
| guest password | address, `localStorage`, `sessionStorage`, IndexedDB, cookies | read the router (`/guests/:id/done` holds the value id only); static scan of `extension/src`; storage checked in the guards | no leak: nothing is written to storage, no query string | `leakSweep.views.test.ts` (`the address of a saved guest holds the value id only`, static scan) |
| guest password | the guest list, the result page, the printed slip, the share text and the clipboard | read the views; the list shows name, VLAN, note and status, never the password | by design: the result page, the slip and the share text carry it so the operator can hand it over, and only there; the slip stays in the page until `afterprint` | `tests/guests/PrintShareBar.test.ts`, `tests/guests/share.test.ts` |
| settings values (SSID, prefix, VLANs, slip texts: not secret) | all sinks | read | not a secret; saved with the revision check | none |
| dev credentials (`VITE_BASE_URL`, `VITE_USERNAME`, `VITE_PASSWORD`), the demo data and the fake | the built bundle (`dist/`) | `npm run build` runs `scripts/check-dist.mjs`: instance hosts, the `.env` values, private terms, `FAKE_MARKER` | no leak; no source maps are written (Vite's default) | `scripts/check-dist.test.mjs`; `leakSweep.views.test.ts`: `the build writes no source maps` |
| guest password | demo screenshots in `docs/images`, e2e demo data | read | no leak: invented demo data from the fake | none |

## Findings

1. The guest snapshot file, which holds the guest passwords in cleartext, was created readable for everyone
   (mode 644 under the usual umask, both by the refresh job and by a login). Fixed in
   `typescript/src/core/cache/SnapshotCache.ts` (`restrictCacheFile`): a missing cache file is created with mode 600;
   an existing one readable by others is tightened, and if that fails (the file belongs to another user) a warning is
   logged. So that the owner-only file can't lock the logins (the service user, then uid 998, now 65998) out, a ct-radius command run as root (e.g.
   `docker exec` without `-u`) hands the file to the owner of the cache directory; docs/setup.md tells operators to
   run commands in the container as the service user (`-u 65998:65998`).
2. `setup/generate-necessary-files.sh` copied `var.env` and `clients.conf` readable for everyone before the operator
   fills in the secrets. Fixed: both are created with mode 600.
3. Extension: a ChurchTools request that got no answer (network error, timeout) rejected with an axios error that held
   the request body (a guest's password) and the `CSRF-Token` header in `config`, so `JSON.stringify`, `util.inspect`
   and the console printed both. The views catch it and show fixed texts, so nothing reached the screen, but any
   uncaught throw or future `console.error(e)` would have. Fixed first in the
   extension (`safeClient.ts`), then upstream in ct-utils v0.1.1 (`createClient`), which the extension now uses directly:
   body, session headers, `request`, `event` and `cause` are removed from failed requests; no login decision, call count or cache changes.

## Reported, not fixed here

- ct-utils v0.1.0: `createClient`'s strip didn't reach `error.cause` (a timed-out request kept the aborted request
  with its `Authorization` header there) and removed only `Authorization`, and only with a login token; the latter left the extension's `CSRF-Token` in place (finding 3 above).
  Fixed upstream in ct-utils v0.1.1; ct-radius uses it and dropped its workarounds. ct-pass-store still has to move to
  v0.1.1.
- No further issue found in ct-utils or in ct-pass-store's backend for the pairs above.

## Operator settings

See [Keep secrets out of logs and files](../setup.md#keep-secrets-out-of-logs-and-files) in docs/setup.md: no
FreeRADIUS debug mode or `auth_goodpass`/`auth_badpass` in production, real RADIUS shared secrets, secrets only through
`.env`, Docker access only for administrators, the guest snapshot stays on the host.
