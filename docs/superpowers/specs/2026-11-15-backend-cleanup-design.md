# ct-radius: back to the ct-pass-store backend, one call per login (Design)

> **Superseded in part:** what FreeRADIUS caches (`2026-12-25-accept-attributes-design.md`,
> `2026-12-25-login-limits-design.md`), the secrets file (now `.env`) and the Docker build
> (`2026-12-05-docker-single-image-design.md`).

> Status: draft for review, 2026-11-15. Branch `feature/backend-cleanup` (from `feature/convertToTypescript`).
> Companion to ct-pass-store's branch `feature/backend-cleanup` (`../ct-pass-store`), whose
> `specs/backend-spec.md` is the reference for every backend behavior cited here as "backend spec n.n".

## 1. Intent and why

WiFi logins take nearly 10 seconds. Some phones (Samsung especially) give up after about 2 seconds and report that
they can't connect, and handovers between access points sometimes fail. ct-radius started reading passwords
straight from ChurchTools (commit `24e7ade`, "bypass backend for speed reasons") because the old backend was slow.

The ct-pass-store backend was redesigned (`feature/backend-cleanup` there): new `/v1` API, RFC 9457 errors, machine
clients that sign their own JWTs, and a check that locks out deleted or archived persons within 10 minutes. Only the
backend's service user may read `passwordStore` now (extension spec 6.1), so the direct read stops working, and it
also skips the gone-person check.

This change makes ct-radius use the backend again, and removes the biggest delay, which a sandbox test found in
FreeRADIUS, not in ct-radius: the script ran **three times per login**.

Success: passwords come only from the backend; ct-radius runs once per login; repeat logins and handovers within
15 minutes need no ct-radius run and come in clearly under 2 seconds; a person removed from ChurchTools or from the
WiFi groups loses access within about 15 minutes.

**Aim, not a pass/fail condition (owner, 2026-11-15):** every login clearly under 2 seconds. A cache miss gets much
faster this round (one run instead of three), but it still makes all of today's ChurchTools calls, so it isn't
guaranteed under 2 s; the owner's follow-up (section 8) closes the rest. This round isn't measured against a live
system.

## 2. Findings this design rests on

Measured in a local sandbox (FreeRADIUS 3.2.5 from the Ubuntu 24.04 packages, the repo's configs, a dummy script
instead of ct-radius, `eapol_test` doing PEAP/MSCHAPv2):

- **Three calls per login today.** `inner-tunnel` runs the `node` call at the top of `authorize`, which runs for each
  of the three inner EAP messages: identity (`…01`), MSCHAPv2 response (`…1a02`), success ack (`…1a03`). Only the
  MSCHAPv2 response needs a password.
- **`Auth-Type mschap` runs exactly once.** For EAP-MSCHAPv2, `eap_mschapv2` runs the inner-tunnel's
  `Auth-Type mschap` (the implicit section of the bare `mschap` line), **not** `Auth-Type MS-CHAP`. A call placed in
  `Auth-Type MS-CHAP` never ran and every login was rejected.
- **The VLAN must go into `outer.session-state`.** Set in `reply` at that point it only reaches the intermediate
  Access-Challenge and is lost. The `default` server's `post-auth` already copies `session-state` into the final
  Access-Accept.
- **Answer cache works**, including a password change while cached, if the stale `NT-Password` is removed before the
  retry (see 5.1).
- Successful logins took 20–60 ms in the sandbox; rejects about 1 s (FreeRADIUS `reject_delay`, intended).

Measured for the backend client (Node 24.12, warm, median of 15): `jose` 6.2 import 57 ms, signing 6 ms; built-in
crypto 7 ms / 1 ms. ct-radius' existing imports already cost about 240 ms warm (churchtools-client ~110 ms, zod
~75 ms); the first run after boot took 1.7 s for imports alone.

ChurchTools calls ct-radius makes today (from the code, not measured), for context:
client login per module (a `401`, then `whoami?login_token`, then the retry), the full person list
(`getAllPages /persons`) whenever the 60 s user cache expired or the username is unknown (every guest), then
`/persons/{id}/groups`, and for guests the 3 KV calls. These stay as they are this round (non-goal, see 3).

## 3. Goals, non-goals, anti-goals

**Goals**

1. ct-radius runs **once** per login (FreeRADIUS config).
2. FreeRADIUS caches a successful answer for **15 minutes** (the owner accepts a 10–15 min lockout delay).
3. ct-radius reads the encrypted password only through `GET /v1/entries/{id}` of the backend, authenticated as a
   registered machine client (Ed25519 JWT, backend spec 4.4a), with a timeout.
4. `entry-not-found` and `person-not-found` mean "reject"; every other answer is an error, logged as one.
5. Setup and docs describe the new registration.
6. Everything is tested locally with mocks; no live system is touched.

**Non-goals (this round)**

- Fewer ChurchTools calls and smarter caching in ct-radius (user lookup, groups, per-person refresh, shared client,
  `Login` header). The owner does this later; list it as a follow-up.
- A long-running ct-radius service instead of one process per login.
- Changes to ct-guests' data source.
- Changes to the ct-pass-store repository.

**Anti-goals** (would make it a failure even if it works)

- **TLS session resumption** between phone and FreeRADIUS. The owner rejected it for security reasons; the EAP
  config stays basic (no `cache` in `tls-config`).
- Any path that reads `passwordStore` directly from ChurchTools.
- Caching anything about passwords inside ct-radius (SQLite or files). The only answer cache is FreeRADIUS' in-memory
  one.
- Treating an unclear backend answer (wrong URL, `5xx`, misconfigured, invalid token) as "no password" silently.
- Tests against any live ChurchTools instance or backend (see 7).

## 4. Constraints

- FreeRADIUS 3.2.x (Ubuntu 24.04 package, as in `docker/ct-radius-base`). Node 24 (nodesource `setup_24.x`).
- ct-radius stays a process started per request by FreeRADIUS' backtick exec, printing RADIUS attributes on stdout,
  as today (`index.ts`, `RadiusResponse`).
- Backend contract (backend spec 4.1, 4.3, 4.4a, 4.5, 4.9):
  - Token header `{"alg":"EdDSA","typ":"JWT","kid":"<client id>"}`; claims `iss` = `sub` = client id, `aud` =
    backend URL normalized without trailing slash and **identical to `settings.backendUrl`**, `iat`, `exp`
    (lifetime > 0 and ≤ 300 s; use 60), `jti` unique per request (16–128 chars; use 16 random bytes hex).
  - A fresh token per request. A repeated `jti` is `401 invalid-token`.
  - `200 {"secondaryPwd": "<base64 RSA-OAEP-SHA256 ciphertext>"}`; errors are `application/problem+json` whose `type`
    is `https://github.com/lub90/ct-pass-store/blob/main/backend/docs/problems.md#<slug>`.
  - Clock roughly in sync: `iat` at most 30 s in the future, `exp` at most 30 s in the past.
- The client's Ed25519 key is separate from the RSA decryption key (backend spec 4.4a.1).
- Public key format for registration: the raw 32 bytes, base64url (as Node exports a JWK's `x`), validated by
  `../ct-pass-store/shared/access-client-cases.json`.
- Password character set stays `[A-Za-z0-9!@$%&*-_+=?.]` (contract with backend spec 5.1.1; unchanged).
- Secrets come only from environment variables, never from `config.json` (existing rule in `CtGroupsModule` and
  `Config`).

## 5. Design

### 5.1 FreeRADIUS (`freeradius-configs/`)

Decided, and proven in the sandbox (working copy: the spike's `inner-tunnel.cache-working` and
`ct_answer_cache.working`; reproduce them, don't copy the spike paths).

`inner-tunnel`:

- **Remove** the `update control { … node … }` call and the `update reply { Tunnel-* }` block from `authorize`.
- In `authenticate`, replace the bare `mschap` line with an `Auth-Type mschap { … }` section that:
  1. looks up the answer cache read-only (`control:Cache-Read-Only := yes`, call the cache module, check `notfound`
     **directly** after the module call; unlang `if` tests the last statement's result, so an `update` in between
     masks it), then removes `Cache-Read-Only`;
  2. on a miss: marks the answer fresh (e.g. `control:Tmp-String-0 := "fresh"`), runs the ct-radius command
     (`control: += \`…\``), and rejects explicitly if `control:Auth-Type == Reject` or no `Cleartext-Password` came
     back;
  3. runs `mschap` with `reject = 1` so a failed check doesn't end the section;
  4. on reject: a fresh answer → `reject`. A cached answer → the password may have changed: expire the entry
     (`control:Cache-TTL := 0`, call the cache module), remove `Cleartext-Password`, **`NT-Password`** (mschap left
     the old hash there; without removing it the retry fails) and the `Ct-Tunnel-*` attributes, remove
     `reply:MS-CHAP-Error`, run the command again, reject explicitly as in 2., run `mschap` once more;
  5. on success: store a fresh answer in the cache; write `Tunnel-Type`, `Tunnel-Medium-Type`,
     `Tunnel-Private-Group-Id` from the `Ct-Tunnel-*` control attributes into **`outer.session-state`**.
- Keep `Auth-Type MS-CHAP { mschap }` as it is (unused for EAP).

New module `mods-enabled/ct_answer_cache` (`rlm_cache`, `rlm_cache_rbtree` driver, in memory):
key `%{User-Name}` (the inner name, including any `#<vlan>` suffix, so each VLAN request is cached separately),
`ttl = 900`, `add_stats = no`, storing `control:Cleartext-Password` and the three `control:Ct-Tunnel-*` attributes.
Copy it in `docker/ct-radius-server/Dockerfile`.

Consequences to document (owner accepted the 15 min):

- A person removed from the WiFi groups, from ChurchTools, or a guest past their end date can connect for up to
  15 minutes from their last successful login.
- A wrong password expires that user's cache entry and costs one ct-radius run; anyone who knows a username can force
  such runs (each reject still waits `reject_delay`).
- The cache is empty after a FreeRADIUS restart.
- The cleartext password stays in FreeRADIUS' memory up to 15 minutes (FreeRADIUS already holds it during each login).

### 5.2 Backend client (`typescript/src/core/modules/ct-groups/`)

`CtPasswordService` keeps its public behavior (`getCleartextPwd(personId)` → password or `undefined`) and its RSA
decryption, but gets the ciphertext from the backend instead of `ExtensionData`:

- **Library:** `jose` (owner's choice: well tested; costs about 55 ms per process start). Sign with
  `SignJWT` and an Ed25519 `KeyObject` loaded with `crypto.createPrivateKey({ key, passphrase })` (jose's
  `importPKCS8` doesn't read encrypted PEM).
- **Request:** `GET <backendUrl>/v1/entries/<id>`, `Authorization: Bearer <jwt>`, `Accept: application/json`,
  `fetch` with `AbortSignal.timeout(3000)`. *(Designer's call:)* 3 s, because a request that slow has already lost
  the phone (about 2 s), and the error still shows up clearly in the log. FreeRADIUS' exec timeout (10 s) stays above it.
- **Answers:**
  - `200` with a non-empty string `secondaryPwd` → decrypt as today. Anything else in a `200` (no JSON, missing field)
    is an error.
  - Problem `type` `…#entry-not-found` or `…#person-not-found` → `undefined` (the module rejects, as for "no password"
    today). Log `info` with the slug.
  - Any other answer (other problem types, a `404` without a known problem type, non-problem bodies, network error,
    timeout) → throw an error whose message carries status, `type` slug, `title` and `detail` (never the token). The
    existing error path turns it into a reject and logs it as `error`.
  - Compare the full `type` URI, not only the fragment, so a foreign server can't fake it with a matching slug.
- **The backend authenticates through HTTPS.** The public key isn't secret (it's in ChurchTools), so a fake backend
  could hand out the ciphertext of a password it knows and log in to WiFi as anyone. Certificate checking therefore
  stays at Node's default (chain and hostname verified): no custom agent or dispatcher that weakens it, and
  ct-radius refuses to start if `NODE_TLS_REJECT_UNAUTHORIZED` is `0`. `aud` ties each token to the configured
  backend URL, so a token that ends up elsewhere is useless there.
- Remove the `ExtensionData` dependency and the `passwordStore` constants from ct-groups. ct-guests keeps
  `ExtensionData`.

### 5.3 Configuration

`ct-groups.credentials` in `config.json` gains (names are the builder's call, these are proposals):

| Field | Where | Meaning |
| --- | --- | --- |
| `backendUrl` | `config.json` | `https://` URL of the ct-pass-store backend; trailing slash removed; no query, fragment or credentials; must equal `settings.backendUrl` in ct-pass-store |
| `machineClientId` | `config.json` | the client `id` registered in ct-pass-store (`^[a-z0-9-]{3,40}$`), default `ct-radius` |
| `pathToMachineClientKey` | `config.json` | path to the encrypted Ed25519 PEM, e.g. `/ct-radius/machine-client.pem` |
| `CT_GROUPS_MACHINE_CLIENT_KEY_PWD` | env (`var.env`) | passphrase of that key; must not be in `config.json` |

Keep `pathToPrivateDecryptionKey`, `CT_GROUPS_PRIVATE_DECRYPTION_KEY_PWD`, `usernameFieldName`. `CT_API_TOKEN` and
`CT_SERVER_URL` stay for the ChurchTools calls (user lookup, groups, guests). The key file must be encrypted, like the
decryption key (reuse `isEncryptedPrivateKey`).

### 5.4 Key generation and registration

- A `keygen` command in the ct-radius CLI creates an Ed25519 key pair, writes the private key as encrypted PKCS#8 PEM
  (passphrase from the env var or prompted), file mode `600`, refuses to overwrite an existing file, and prints the
  public key as base64url (JWK `x`) plus the client id to paste into the extension. *(Designer's call:)* after that,
  `setup/set-permissions.sh` applies the same ownership and mode as to `decryption.pem` (root:freerad, `640`), so
  the container's `freerad` user can read it.
- The existing authorize invocation (`--config --env --username`, used by FreeRADIUS) must keep working unchanged.
- Registration is done by a member of ct-pass-store's admin group on the extension's access page: id, name, public
  key, permission `entries:read`. It replaces the "Read Access User"; the ct-radius ChurchTools account no longer needs
  rights on ct-pass-store's categories (it still needs the person and group read rights it uses today).

### 5.5 Rollout *(designer's call)*

Hard cut-over, no fallback (a direct `passwordStore` read is an anti-goal). The ct-pass-store backend is itself a
breaking redesign, so both are switched together. The docs list the order: deploy the new backend and run the
extension migration → `keygen` and register the client → set `backendUrl`, client id and key path in `config.json` →
deploy ct-radius and the new FreeRADIUS configs. An old `config.json` without the new fields fails at startup with a
message that names the missing fields and points to the setup doc.

### 5.6 Docs and setup files

Update `docs/setup.md` (new registration instead of "Read Access User", keygen step, `backendUrl` must match,
clock sync), `docs/ct-groups.md` (new fields, error meanings, the 15-minute cache and its consequences),
`setup/config.json`, `setup/config-reference.jsonc`, `setup/var.env`, `setup/generate-necessary-files.sh` and
`setup/set-permissions.sh` if they handle key files, `docker-compose.yml` mounts if a new file must be mounted.

## 6. Approaches considered

**FreeRADIUS, one call per login**

| Option | Result |
| --- | --- |
| Call in `Auth-Type MS-CHAP` | Never runs for EAP-MSCHAPv2; every login rejected (measured) |
| **Call in `Auth-Type mschap`** (picked) | Exactly one run per login, VLAN delivered via `outer.session-state` (measured) |
| Filter `authorize` by EAP bytes (`EAP-Message =~ /^0x02..[0-9a-f]{4}1a02/`) | Would work, but depends on parsing packet bytes; not needed |

**Speeding up handovers**

| Option | Result |
| --- | --- |
| TLS session resumption | Rejected by the owner (security; skips our checks entirely) |
| **15-minute answer cache in FreeRADIUS** (picked) | Handovers need no ct-radius run; password changes handled by one retry (measured) |
| No cache | Simplest config, but every handover pays Node start + ChurchTools + backend |

**JWT signing**

| Option | Result |
| --- | --- |
| Built-in `node:crypto`, own ~40 lines | No dependency, ~1 ms |
| **`jose`** (picked by the owner) | Well tested; +~55 ms import per process start |

## 7. Testing

Local only, everything mocked. Live tests later and only against the **jeremia** ChurchTools instance and its
backend, and only when the owner asks.

- **Backend client (vitest):** mock `fetch` with answers shaped exactly like backend spec 4.5 and 4.9 (use the
  problem slugs, titles and statuses from `../ct-pass-store/backend/docs/problems.md`). Cover: `200` decrypts; the two
  not-found types → `undefined`; other problem types, `404` `not-found`, a `404` with a foreign `type`, HTML/plain
  bodies, `500`, `502`, `503`, network error and timeout → error with status/slug/title/detail and without the token.
- **Token:** verify each produced JWT with the public key and check header (`alg`, `typ`, `kid`), `iss` = `sub` =
  `kid`, `aud` normalized, `exp - iat` = 60, `jti` 32 hex chars and different on every call.
- **Key format:** the `keygen` public key is accepted under the rules of
  `../ct-pass-store/shared/access-client-cases.json` (read the file, don't copy cases).
- **Config:** invalid `backendUrl` (http, query, fragment, credentials), invalid client id, key passphrase in JSON,
  unencrypted key → clear startup errors. Existing fixtures under `typescript/tests/**/fixtures` extended.
- **Rewrite** `tests/core/modules/ct-groups/CtPasswordService.test.ts` (it asserts the old `ExtensionData` read).
- **FreeRADIUS:** keep the sandbox test as a repeatable local script (unpacked FreeRADIUS packages, the repo configs,
  a dummy script, `eapol_test`) that checks: one call per login, VLAN in the final accept, wrong password rejected,
  cached login without a call, password change while cached accepted, dummy reject not cached. Use a short TTL in
  the test.

## 8. Follow-ups (not this round)

- Fewer ChurchTools calls and better caching in ct-radius, refreshing only the persons in question (owner's to-do):
  negative cache for unknown usernames, separate TTLs for username→ID and groups, one shared client with the
  `Login` header instead of the `401`/`whoami` round trip.
- Startup cost: `churchtools-client` (~110 ms) and `zod` (~75 ms) dominate the imports.
- Possibly a long-running ct-radius service.
- The items in `../ct-pass-store/TODO.md`, section "ct-radius", that this round doesn't cover (guest passwords in
  cleartext, CI, shared libraries, package metadata).

## 9. Left to the builder

Exact config field names and CLI shape of `keygen`; module and file layout inside ct-groups; how the FreeRADIUS test
script is invoked (npm script or shell script); log wording; how much of the docs to restructure while updating them.
