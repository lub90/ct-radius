# ct-radius Backend Cleanup Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** ct-radius gets passwords from the ct-pass-store backend again (signed machine-client JWT, `GET /v1/entries/{id}`), and FreeRADIUS runs ct-radius once per login with a 15-minute answer cache.

**Architecture:** FreeRADIUS calls ct-radius from the inner-tunnel's `Auth-Type mschap` section (runs once per PEAP/MSCHAPv2 login) behind an in-memory `rlm_cache`. In ct-groups, a new `PassStoreBackendClient` signs a `jose` EdDSA token per request with an encrypted Ed25519 key and fetches the ciphertext. `CtPasswordService` decrypts it as before. ChurchTools user and group lookups stay unchanged.

**Tech Stack:** TypeScript (Node 24, ESM, `module: nodenext`), vitest 4, zod 4, `jose` ^6.2, FreeRADIUS 3.2 (Ubuntu 24.04 package), `eapol_test`.

**Spec:** [docs/superpowers/specs/2026-11-15-backend-cleanup-design.md](../specs/2026-11-15-backend-cleanup-design.md). Backend reference: `../ct-pass-store/specs/backend-spec.md` on branch `feature/backend-cleanup` (sections 4.1, 4.3, 4.4a, 4.5, 4.9).

## Global Constraints

- **Tests are local and mocked only.** Never contact a live ChurchTools instance or backend. Live tests come later, only against the jeremia instance, and only when the owner asks. (`apt-get download` of the Ubuntu FreeRADIUS packages in Task 1 is allowed.)
- Never read `passwordStore` from ChurchTools; no fallback to it.
- Never cache passwords inside ct-radius (no SQLite, no files).
- No TLS session resumption: `freeradius-configs/eap` stays unchanged.
- Secrets come from environment variables only; a secret found in `config.json` is a startup error (existing pattern in `CtGroupsModule.loadConfig`).
- Token: header `{"alg":"EdDSA","typ":"JWT","kid":<clientId>}`; claims `iss` = `sub` = clientId, `aud` = normalized backendUrl, `iat` = now, `exp` = `iat + 60`, `jti` = `crypto.randomBytes(16).toString("hex")`, fresh per request.
- Request: `GET ${backendUrl}/v1/entries/${personId}`, headers `Authorization: Bearer <jwt>` and `Accept: application/json`, `signal: AbortSignal.timeout(3000)`.
- Problem type base URI: `https://github.com/lub90/ct-pass-store/blob/main/backend/docs/problems.md#`. Compare the **full** URI. Only `entry-not-found` and `person-not-found` mean "no password".
- Error messages and logs never contain the JWT, the passwords or the key passphrases.
- ct-radius refuses to start if `process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0"`. No custom fetch agent or dispatcher.
- Answer cache TTL `900` in the shipped config.
- The FreeRADIUS call line (`--log … --config … --env … --username '%{User-Name}'`) keeps working unchanged.
- Run all vitest commands from `typescript/`. The baseline is 28 files and 398 tests passing.

## Review Focus

1. **A user with no VLAN** (ct-radius prints only `Cleartext-Password`): the final accept must carry no empty `Tunnel-*` attributes and the login must succeed. The block in Task 1 guards the `outer.session-state` update; the scenario is `novlan` in Task 1's test script.
2. **A captive proxy or web server answering `200` with HTML, or `200` JSON without `secondaryPwd`:** this is an error, never "no password". Covered in Task 4 (`200 with HTML body`, `200 without secondaryPwd`).
3. **`backendUrl` with a trailing slash** in `config.json`: normalized before it is used in both the URL and `aud`, so no `//v1` path and no `aud` mismatch. Covered in Task 2 (schema) and Task 4 (`trailing slash normalized`).
4. **A `404` from a wrong URL** (problem `type` `…#not-found`, a foreign `type` with the same slug, or no problem body): an error, not "no password". Covered in Task 4.
5. **A slow or unreachable backend:** fails after 3 s with a clear error and no token in the message. Covered in Task 4 (`timeout`, `network error`, `error message has no token`).

---

### Task 1: FreeRADIUS runs ct-radius once per login, with a 15-minute answer cache

**Files:**
- Modify: `freeradius-configs/inner-tunnel` (`authorize` lines 17–27 removed; `authenticate`: the bare `mschap` line replaced)
- Create: `freeradius-configs/ct_answer_cache`
- Modify: `docker/ct-radius-server/Dockerfile` (copy the new module)
- Create: `freeradius-configs/tests/run-eap-tests.sh`, `freeradius-configs/tests/fake-ct-radius.sh`, `freeradius-configs/tests/README.md`
- Modify: `.gitignore` (add `freeradius-configs/tests/.cache/`)

**Interfaces:**
- Consumes: ct-radius stdout contract (unchanged): `Cleartext-Password := "…"` plus optional `Ct-Tunnel-Type`, `Ct-Tunnel-Medium-Type`, `Ct-Tunnel-Private-Group-Id` lines, or `Auth-Type := Reject`.
- Produces: `freeradius-configs/tests/run-eap-tests.sh`, exit 0 if all scenarios pass and non-zero otherwise.

- [ ] **Step 1: Write the test script `freeradius-configs/tests/run-eap-tests.sh`**

It reproduces the sandbox that proved this design. Everything goes under `freeradius-configs/tests/.cache/` (gitignored):

1. If `.cache/root/usr/sbin/freeradius` is missing, `apt-get download freeradius freeradius-common freeradius-config libfreeradius3`, then `dpkg -x` each `.deb` into `.cache/root`.
2. Build `.cache/raddb`:
   - copy `.cache/root/etc/freeradius/3.0`;
   - in `radiusd.conf`, point `logdir`, `raddbdir`, `run_dir` and `libdir` into `.cache` and comment out `user = freerad` and `group = freerad`;
   - symlink the Debian default modules into `mods-enabled`: `always attr_filter chap date detail detail.log digest dynamic_clients echo exec expiration expr files linelog logintime mschap ntlm_auth pap passwd preprocess radutmp realm replicate soh sradutmp totp unix unpack utf8`;
   - copy in `freeradius-configs/{default,inner-tunnel,eap,dictionary,ct_answer_cache}`, putting `eap` and `ct_answer_cache` into `mods-enabled/`;
   - write `clients.conf` with `client localhost { ipaddr = 127.0.0.1  secret = testing123 }`;
   - generate a 2-day self-signed CA and a server certificate (key passphrase `spikepw`) into `certs/`.
3. In the copied `inner-tunnel`, replace every `/usr/bin/node /ct-radius/dist/index.js --log … --env /ct-radius/var.env` prefix with the absolute path of `fake-ct-radius.sh`. In the copied `ct_answer_cache`, set `ttl = 6`.
4. Run the server with `LD_LIBRARY_PATH=.cache/root/usr/lib/freeradius CT_RADIUS_PRIVATE_SERVER_KEY_PWD=spikepw freeradius -X -D .cache/root/usr/share/freeradius -d .cache/raddb`, in the background, logging to `.cache/server.log`. Wait for `Ready to process requests`, and kill the server on exit (`trap`; kill by PID, never `pkill -f`).
5. Run the scenarios with `eapol_test -c <peap conf> -s testing123 -a 127.0.0.1`. The peap conf is `eap=PEAP`, `identity="alice"`, `anonymous_identity="anonymous"`, `phase2="auth=MSCHAPV2"`, `ca_cert` set to the test CA, and a `password` per scenario. Before each login, truncate `.cache/calls.log`.

| # | fake mode / stored pw | client pw | Expect | calls | VLAN attr 81 |
|---|---|---|---|---|---|
| 1 | ok / `Test1234!pass` | `Test1234!pass` | SUCCESS | 1 | `3432` |
| 2 | same | same | SUCCESS | 0 | `3432` |
| 3 | same | `WrongPassword1!` | FAILURE | 1 | – |
| 4 | same | `Test1234!pass` | SUCCESS | 1 | `3432` |
| 5 | stored pw → `NewPass5678!x` | `NewPass5678!x` | SUCCESS | 1 | `3432` |
| 6 | same | `NewPass5678!x` | SUCCESS | 0 | `3432` |
| 7 | sleep 7 s, mode `reject` | `NewPass5678!x` | FAILURE | 1 | – |
| 8 | same | `NewPass5678!x` | FAILURE | 1 | – |
| 9 | mode `error` (prints reject, exits 1) | `NewPass5678!x` | FAILURE | 1 | – |
| 10 | sleep 7 s, mode `novlan` | `NewPass5678!x` | SUCCESS | 1 | absent; also no attribute 64 or 65 in the final accept |
| 11 | mode `ok` | `NewPass5678!x` | SUCCESS | 0 (still cached from 10) | absent |

Print one line per scenario. Exit 1 on the first mismatch, with the scenario number and the tail of `server.log`.

`fake-ct-radius.sh` appends one line per call to `.cache/calls.log`. It reads its mode from `.cache/mode` and the password from `.cache/pw`:
- `ok`: print the password line and `Ct-Tunnel-Type := 13`, `Ct-Tunnel-Medium-Type := 6`, `Ct-Tunnel-Private-Group-Id := 42`;
- `novlan`: print the password line only;
- `reject`: print `Auth-Type := Reject`;
- `error`: print `Auth-Type := Reject` and `exit 1`.

- [ ] **Step 2: Run it against the current configs to verify it fails**

Run: `bash freeradius-configs/tests/run-eap-tests.sh`
Expected: FAIL at scenario 1 with `calls=3` (today's config calls ct-radius three times).

- [ ] **Step 3: Create `freeradius-configs/ct_answer_cache`**

```
# CtRADIUS: remembers a successful ct-radius answer for 15 minutes, so repeat logins and
# handovers between access points need no ct-radius run. Only successful answers are stored.
cache ct_answer_cache {
    driver = "rlm_cache_rbtree"
    key = "%{User-Name}"
    ttl = 900
    add_stats = no
    update {
        &control:Cleartext-Password := &control:Cleartext-Password
        &control:Ct-Tunnel-Type := &control:Ct-Tunnel-Type
        &control:Ct-Tunnel-Medium-Type := &control:Ct-Tunnel-Medium-Type
        &control:Ct-Tunnel-Private-Group-Id := &control:Ct-Tunnel-Private-Group-Id
    }
}
```

Add `COPY ./freeradius-configs/ct_answer_cache /etc/freeradius/3.0/mods-enabled/ct_answer_cache` to `docker/ct-radius-server/Dockerfile`, next to the `eap` copy.

- [ ] **Step 4: Change `freeradius-configs/inner-tunnel`**

Remove the `# CtRADIUS: Call external script…` `update control` block and the `# CtRADIUS: Copy VLAN attributes…` `update reply` block from `authorize`. In `authenticate`, replace the bare `mschap` line under `# Allow EAP authentication` with the block below. This is the block tested in the sandbox, plus the VLAN guard from Review Focus 1. Keep `Auth-Type MS-CHAP { mschap }` unchanged. Comments in the block explain *why* (unlang checks the last statement's result, the stale `NT-Password`), so keep them.

```
        # CtRADIUS: EAP-MSCHAPv2 runs this section once per login (the MSCHAPv2 answer), not
        # Auth-Type MS-CHAP and not for the identity or the success ack. ct-radius runs here only.
        Auth-Type mschap {
            # 1) Look up a cached answer (read only). Check "notfound" right after the module:
            #    unlang tests the result of the last statement.
            update control {
                &Cache-Read-Only := yes
            }
            ct_answer_cache
            if (notfound) {
                # 2) Cache miss: ask ct-radius once
                update control {
                    &Cache-Read-Only !* ANY
                    &Tmp-String-0 := "fresh"
                }
                update control {
                    &control: += `/usr/bin/node /ct-radius/dist/index.js --log /ct-radius/authorize.log --config /ct-radius/config.json --env /ct-radius/var.env --username '%{User-Name}'`
                }
                if (&control:Auth-Type == Reject || !&control:Cleartext-Password) {
                    reject
                }
            }
            else {
                update control {
                    &Cache-Read-Only !* ANY
                }
            }

            # 3) Check the password; on reject keep going so we can retry once
            mschap {
                reject = 1
            }
            if (reject) {
                # A fresh answer failed: the password really is wrong
                if (&control:Tmp-String-0 == "fresh") {
                    reject
                }
                # 4) A cached answer failed: the password may have changed. Expire the entry and ask
                #    once more. mschap left the old NT-Password hash behind; without removing it the
                #    retry checks the old password again.
                update control {
                    &Cache-TTL := 0
                }
                ct_answer_cache
                update control {
                    &Cache-TTL !* ANY
                    &Cleartext-Password !* ANY
                    &NT-Password !* ANY
                    &Ct-Tunnel-Type !* ANY
                    &Ct-Tunnel-Medium-Type !* ANY
                    &Ct-Tunnel-Private-Group-Id !* ANY
                    &Tmp-String-0 := "fresh"
                }
                update reply {
                    &MS-CHAP-Error !* ANY
                }
                update control {
                    &control: += `/usr/bin/node /ct-radius/dist/index.js --log /ct-radius/authorize.log --config /ct-radius/config.json --env /ct-radius/var.env --username '%{User-Name}'`
                }
                if (&control:Auth-Type == Reject || !&control:Cleartext-Password) {
                    reject
                }
                mschap
            }

            # 5) Success: store a fresh answer, hand the VLAN to the final accept. Set in "reply" here
            #    it would only reach the intermediate Access-Challenge; the default server's post-auth
            #    copies session-state into the final Access-Accept.
            if (&control:Tmp-String-0 == "fresh") {
                ct_answer_cache
            }
            if (&control:Ct-Tunnel-Private-Group-Id) {
                update outer.session-state {
                    Tunnel-Type := "%{control:Ct-Tunnel-Type}"
                    Tunnel-Medium-Type := "%{control:Ct-Tunnel-Medium-Type}"
                    Tunnel-Private-Group-Id := "%{control:Ct-Tunnel-Private-Group-Id}"
                }
            }
        }
```

- [ ] **Step 5: Run the test script to verify it passes**

Run: `bash freeradius-configs/tests/run-eap-tests.sh`
Expected: all 11 scenarios print OK, exit 0.

- [ ] **Step 6: Write `freeradius-configs/tests/README.md`**

Cover what the test proves, its prerequisites (`eapol_test`, `apt-get download` on Ubuntu 24.04, no root needed), and that it never contacts ChurchTools.

- [ ] **Step 7: Commit**

```bash
git add freeradius-configs docker/ct-radius-server/Dockerfile .gitignore
git commit -m "FreeRADIUS: run ct-radius once per login, 15-minute answer cache"
```

---

### Task 2: ct-groups config for the backend

**Files:**
- Modify: `typescript/src/core/modules/ct-groups/CtGroupsConfigSchema.ts` (`CredentialsConfigSchema`)
- Modify: `typescript/src/core/modules/ct-groups/CtGroupsModule.ts` (`loadConfig`, constructor)
- Modify: `typescript/src/core/modules/ct-groups/constants.ts`
- Modify fixtures: every JSON under `typescript/tests/core/modules/ct-groups/fixtures/{valid_configs,invalid_configs}/` and `typescript/tests/core/modules/ct-groups/authorize-fixtures/*/config.json` (add the new fields so the existing cases keep testing what they tested); the `valid_envs/*.env` files (add `CT_GROUPS_MACHINE_CLIENT_KEY_PWD`)
- Create fixtures: the invalid configs `ctgroups_invalid_backendUrl_http.json`, `…_backendUrl_query.json`, `…_backendUrl_fragment.json`, `…_backendUrl_credentials.json`, `…_machineClientId_uppercase.json`, `…_machineClientId_short.json`, `…_machine_key_not_pem.json`, `…_contains_machineClientKeyPassword.json`; the invalid env `missing_machine_key_pwd.env`
- Test: `typescript/tests/core/modules/ct-groups/CtGroupsModule/CtGroupsModule.constructor.test.ts`

**Interfaces:**
- Produces, in `CtGroupsConfig["credentials"]`:
  - `backendUrl: string`: `https://`, trailing slashes removed, no query, fragment, username or password;
  - `machineClientId: string`: matches `^[a-z0-9-]{3,40}$`, default `"ct-radius"`;
  - `pathToMachineClientKey: string`: ends with `.pem`;
  - `machineClientKeyPassword: string`: from env `CT_GROUPS_MACHINE_CLIENT_KEY_PWD`, min length 1.
- Produces `CT_GROUPS.PROBLEM_TYPE_BASE = "https://github.com/lub90/ct-pass-store/blob/main/backend/docs/problems.md#"`. Remove `CT_PASS_STORE_EXTENSION_KEY`, `CT_PASS_STORE_SETTINGS_CATEGORY_NAME` and `CT_PASS_STORE_PASSWORD_CATEGORY_NAME` once nothing uses them (Task 5).

- [ ] **Step 1: Write the failing tests**

In `CtGroupsModule.constructor.test.ts`, extend `beforeEach` to also delete `CT_GROUPS_MACHINE_CLIENT_KEY_PWD` and `NODE_TLS_REJECT_UNAUTHORIZED`, and set `CT_GROUPS_MACHINE_CLIENT_KEY_PWD = "mpwd"` where the existing tests set the other env vars. Add:

```ts
it("normalizes backendUrl by removing trailing slashes", () => {
  const raw = { ...require(validConfigs[0]) };
  raw.credentials = { ...raw.credentials, backendUrl: "https://pass.example.org/backend//" };
  const mod = new CtGroupsModule(fakeClient(), raw, fakeLogger());
  expect((mod as any).config.credentials.backendUrl).toBe("https://pass.example.org/backend");
});

it("defaults machineClientId to ct-radius", () => {
  const raw = { ...require(validConfigs[0]) };
  const { machineClientId, ...creds } = raw.credentials;
  raw.credentials = creds;
  expect((new CtGroupsModule(fakeClient(), raw, fakeLogger()) as any).config.credentials.machineClientId).toBe("ct-radius");
});

it("refuses to start when TLS certificate checks are disabled", () => {
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
  expect(() => new CtGroupsModule(fakeClient(), require(validConfigs[0]), fakeLogger())).toThrow(/NODE_TLS_REJECT_UNAUTHORIZED/);
});
```

The new invalid fixtures are picked up by the existing `throws for invalid configs` and `rejects invalid env files` loops.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run tests/core/modules/ct-groups/CtGroupsModule`
Expected: FAIL (the new fields are unknown, so the backendUrl and TLS assertions fail).

- [ ] **Step 3: Implement**

In `CredentialsConfigSchema`, add the four fields. Validate `backendUrl` with `new URL()`: protocol `https:`, empty `search`, `hash`, `username` and `password`. Then strip trailing `/` (zod `.transform`).

In `loadConfig`:
- reject `credentials.machineClientKeyPassword` in the JSON, with the same message style as `privateDecryptionKeyPassword`;
- merge it from `process.env.CT_GROUPS_MACHINE_CLIENT_KEY_PWD`.

At the start of the constructor, throw `Error("NODE_TLS_REJECT_UNAUTHORIZED=0 disables certificate checks for the ct-pass-store backend; remove it.")` if the env var equals `"0"`.

Design 5.5: when any of the new credentials fields is missing, end the `Invalid configuration` message with `See docs/setup.md (ct-pass-store machine client).`. Add the assertion `toThrow(/docs\/setup\.md/)` for `ctgroups_valid_basic.json` without `backendUrl`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/core/modules/ct-groups`
Expected: PASS. (`CtPasswordService.test.ts` still passes until Task 5.)

- [ ] **Step 5: Commit**

```bash
git add typescript/src/core/modules/ct-groups typescript/tests/core/modules/ct-groups
git commit -m "ct-groups: config for the ct-pass-store backend and its machine client"
```

---

### Task 3: Machine key loading and token signing

**Files:**
- Modify: `typescript/package.json`, `typescript/package-lock.json` (`npm install jose@^6.2`)
- Create: `typescript/src/core/modules/ct-groups/MachineToken.ts`
- Create fixtures: `typescript/tests/core/modules/ct-groups/fixtures/keys/machineKey1Encrypted.pem`, `machineKey1Plain.pem`, `machineKey1Passphrase`, `machineKey1Public.txt` (base64url JWK `x`), `rsaNotEd25519Encrypted.pem` (encrypted with the same passphrase). Generate them once with `node:crypto` and commit them.
- Test: `typescript/tests/core/modules/ct-groups/MachineToken.test.ts`

**Interfaces:**
- Produces:
  - `loadMachineKey(path: string, passphrase: string): crypto.KeyObject`. It throws if the file is unreadable, the key isn't encrypted (reuse `isEncryptedPrivateKey`), the passphrase is wrong, or the key type isn't `"ed25519"`. Messages name the path, never the passphrase.
  - `createMachineToken(key: crypto.KeyObject, clientId: string, audience: string, nowSeconds?: number): Promise<string>`, built with `jose`'s `SignJWT`. The values are in Global Constraints.
  - `publicKeyBase64Url(key: crypto.KeyObject): string`: `crypto.createPublicKey(key).export({ format: "jwk" }).x`.

- [ ] **Step 1: Write the failing tests**

```ts
it("signs a token the public key verifies, with the backend's header and claims", async () => {
  const key = loadMachineKey(encPath, passphrase);
  const jwt = await createMachineToken(key, "ct-radius", "https://pass.example.org", 1_800_000_000);
  const pub = crypto.createPublicKey(key);
  const { payload, protectedHeader } = await jwtVerify(jwt, pub, { currentDate: new Date(1_800_000_010_000) });
  expect(protectedHeader).toEqual({ alg: "EdDSA", typ: "JWT", kid: "ct-radius" });
  expect(payload.iss).toBe("ct-radius");
  expect(payload.sub).toBe("ct-radius");
  expect(payload.aud).toBe("https://pass.example.org");
  expect(payload.iat).toBe(1_800_000_000);
  expect(payload.exp).toBe(1_800_000_060);
  expect(payload.jti).toMatch(/^[0-9a-f]{32}$/);
});
it("uses a new jti on every call", async () => { /* two tokens, different jti */ });
it("rejects an unencrypted key", () => { expect(() => loadMachineKey(plainPath, passphrase)).toThrow(/not encrypted/); });
it("rejects a wrong passphrase without echoing it", () => { /* toThrow; message does not contain "wrong-pass" */ });
it("rejects a non-Ed25519 key", () => { expect(() => loadMachineKey(rsaPath, passphrase)).toThrow(/ed25519/i); });
it("exports the public key as 43-char base64url of 32 bytes", () => {
  const x = publicKeyBase64Url(loadMachineKey(encPath, passphrase));
  expect(x).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(Buffer.from(x, "base64url")).toHaveLength(32);
  expect(Buffer.from(x, "base64url").toString("base64url")).toBe(x); // canonical, backend spec 3.2
  expect(x).toBe(fs.readFileSync(publicTxtPath, "utf8").trim());
});
```

Key-format note (design 7): `../ct-pass-store/shared/access-client-cases.json` pins the backend's *parser*, and ct-radius only *produces* keys. The last test pins the canonical form those cases accept (backend spec 3.2: base64url, 43 chars, round-trips). That way the suite needs no sibling repository.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run tests/core/modules/ct-groups/MachineToken.test.ts`
Expected: FAIL with "Cannot find module …/MachineToken".

- [ ] **Step 3: Implement `MachineToken.ts`**

Load the key with `crypto.createPrivateKey({ key: pem, passphrase })` (jose's `importPKCS8` can't read encrypted PEM), then check `key.asymmetricKeyType === "ed25519"`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/core/modules/ct-groups/MachineToken.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add typescript/package.json typescript/package-lock.json typescript/src/core/modules/ct-groups/MachineToken.ts typescript/tests/core/modules/ct-groups
git commit -m "ct-groups: load the machine client key and sign backend tokens with jose"
```

---

### Task 4: Backend client for `GET /v1/entries/{id}`

**Files:**
- Create: `typescript/src/core/modules/ct-groups/PassStoreBackendClient.ts`
- Test: `typescript/tests/core/modules/ct-groups/PassStoreBackendClient.test.ts`

**Interfaces:**
- Consumes: `createMachineToken` (Task 3), `CT_GROUPS.PROBLEM_TYPE_BASE` (Task 2).
- Produces:
  - `class BackendError extends Error { status?: number; problemSlug?: string }`.
  - `class PassStoreBackendClient`:
    - `constructor(backendUrl: string, clientId: string, key: crypto.KeyObject, logger: pino.Logger, timeoutMs = 3000)`;
    - `getEncryptedPwd(personId: number): Promise<string | undefined>`. It returns the trimmed `secondaryPwd`, returns `undefined` for `entry-not-found` and `person-not-found` (logs `info` with the slug), and throws `BackendError` for everything else. The message includes the status, slug, `title` and `detail` when present, and never the token.
    - The constructor strips trailing `/` from `backendUrl` as well (defense in depth). `personId` must be a positive safe integer, otherwise throw.

- [ ] **Step 1: Write the failing tests**

Mock `globalThis.fetch` with `vi.stubGlobal`. Build problem bodies as in backend spec 4.9:

```ts
const problem = (slug: string, status: number, title: string) =>
  new Response(JSON.stringify({ type: BASE + slug, title, status, detail: `detail of ${slug}` }),
    { status, headers: { "Content-Type": "application/problem+json" } });
```

Generate a real Ed25519 key per test file with `crypto.generateKeyPairSync("ed25519")`.

| Test name | Mocked answer | Expect |
|---|---|---|
| `requests /v1/entries/{id} with a bearer token for the configured backend` | `200 {"secondaryPwd":"abc"}` | URL `https://pass.example.org/v1/entries/56`; `Authorization` matches `^Bearer `; the token verifies with the public key and `aud === "https://pass.example.org"`; `Accept: application/json`; a `signal` is passed; resolves `"abc"` |
| `trailing slash normalized` | client built with `https://pass.example.org/` | URL has no `//v1` |
| `entry-not-found → undefined` | `problem("entry-not-found", 404, "No password entry")` | `undefined`, `logger.info` called |
| `person-not-found → undefined` | `problem("person-not-found", 404, "Person not found")` | `undefined` |
| `not-found route is an error` | `problem("not-found", 404, "Not found")` | rejects `BackendError`, message contains `404`, `not-found`, `Not found`, `detail of not-found` |
| `foreign type with a matching slug is an error` | `{ type: "https://evil.example/problems#entry-not-found", status: 404 }` | rejects `BackendError` |
| `404 without problem body is an error` | `new Response("<html>", { status: 404 })` | rejects `BackendError` |
| `200 with HTML body is an error` | `new Response("<html>login</html>", { status: 200, headers: { "Content-Type": "text/html" } })` | rejects `BackendError` |
| `200 without secondaryPwd is an error` | `200 {}` and `200 {"secondaryPwd":""}` | rejects `BackendError` |
| `invalid-token, token-expired, forbidden, misconfigured, upstream-unavailable, upstream-rate-limited, internal-error are errors` | each problem with its status (401, 401, 403, 500, 502, 503, 500) | rejects `BackendError` with `problemSlug` set |
| `network error` | `fetch` rejects `TypeError("fetch failed")` | rejects `BackendError`, message mentions the backend URL |
| `timeout` | `fetch` rejects `DOMException("…", "TimeoutError")` | rejects `BackendError`, message contains `3000` |
| `error message has no token` | `problem("invalid-token", 401, "Invalid token")` | the caught message doesn't contain the `Authorization` value |
| `invalid personId` | `0`, `-1`, `1.5`, `NaN` | throws; `fetch` not called |

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run tests/core/modules/ct-groups/PassStoreBackendClient.test.ts`
Expected: FAIL with "Cannot find module …/PassStoreBackendClient".

- [ ] **Step 3: Implement `PassStoreBackendClient.ts`**

Parse the body as a problem only when `Content-Type` starts with `application/problem+json`. A `200` must be `application/json` with a non-empty string `secondaryPwd`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/core/modules/ct-groups/PassStoreBackendClient.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add typescript/src/core/modules/ct-groups/PassStoreBackendClient.ts typescript/tests/core/modules/ct-groups/PassStoreBackendClient.test.ts
git commit -m "ct-groups: client for the ct-pass-store backend's GET /v1/entries/{id}"
```

---

### Task 5: CtPasswordService gets the ciphertext from the backend

**Files:**
- Modify: `typescript/src/core/modules/ct-groups/CtPasswordService.ts` (the constructor and `getEncryptedPwd`; decryption unchanged)
- Modify: `typescript/src/core/modules/ct-groups/CtGroupsModule.ts` (`getPasswordService`; drop the `ExtensionData` import)
- Modify: `typescript/src/core/modules/ct-groups/constants.ts` (remove the `CT_PASS_STORE_*` keys)
- Rewrite: `typescript/tests/core/modules/ct-groups/CtPasswordService.test.ts`
- Test: `typescript/tests/core/modules/ct-groups/CtGroupsModule/CtGroupsModule.authorize.test.ts` (add one wiring test)

**Interfaces:**
- Consumes: `PassStoreBackendClient`, `BackendError` (Task 4); `loadMachineKey` (Task 3); config fields (Task 2).
- Produces:
  - `new CtPasswordService(backend: Pick<PassStoreBackendClient, "getEncryptedPwd">, pathToPrivateKey: string, privateKeyPwd: string, logger: pino.Logger)`. The same argument checks as today, with `backend` replacing `extensionData`.
  - `getEncryptedPwd(userId)` validates `userId` as today and delegates. `getCleartextPwd` and `decryptPwd` are unchanged.
  - `CtGroupsModule.getPasswordService()` builds `PassStoreBackendClient(config.credentials.backendUrl, config.credentials.machineClientId, loadMachineKey(config.credentials.pathToMachineClientKey, config.credentials.machineClientKeyPassword), logger)` lazily, as today.

- [ ] **Step 1: Rewrite `CtPasswordService.test.ts`**

Keep the existing constructor and decryption cases, swapping `fakeExtensionData` for `fakeBackend = { getEncryptedPwd: vi.fn() }`. Add:
- `getCleartextPwd decrypts the backend's ciphertext`: encrypt `"Test1234!pass"` with `publicKey1.pem` (RSA-OAEP, SHA-256); the backend mock returns it; expect `"Test1234!pass"`.
- `getCleartextPwd returns undefined when the backend has no entry`.
- `backend errors propagate`: the mock rejects with a `BackendError`; expect a rejection.
- `invalid userId is rejected before calling the backend`.

Delete the cases about `passwordStore` JSON parsing (now the backend's job).

In `CtGroupsModule.authorize.test.ts`, add `builds the password service from the backend config`: point `pathToMachineClientKey` at `machineKey1Encrypted.pem` and set its passphrase in env; stub `fetch` to return `{"secondaryPwd": <ciphertext>}`; mock `getUserdataService` as the other tests do; expect a `ChallengeResponse` whose password is the plaintext, and a fetch URL ending in `/v1/entries/<id>`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run tests/core/modules/ct-groups`
Expected: FAIL (the constructor still expects `ExtensionData`).

- [ ] **Step 3: Implement**

Make the changes listed in Files and Interfaces.

- [ ] **Step 4: Run the full suite and the build**

Run: `npx vitest run && npx tsc --noEmit`
Expected: all tests PASS, no type errors, and `grep -rn "passwordStore\|CT_PASS_STORE" src` finds nothing.

- [ ] **Step 5: Commit**

```bash
git add typescript/src typescript/tests
git commit -m "ct-groups: read encrypted passwords through the ct-pass-store backend"
```

---

### Task 6: `keygen` command

**Files:**
- Create: `typescript/src/keygen.ts`
- Modify: `typescript/src/index.ts` (dispatch before the existing parser)
- Test: `typescript/tests/keygen.test.ts`; extend `typescript/tests/index.test.ts`

**Interfaces:**
- Consumes: `publicKeyBase64Url` (Task 3).
- Produces:
  - `generateMachineKey(outPath: string, passphrase: string): { publicKey: string }`. It writes an Ed25519 key as encrypted PKCS#8 PEM (`cipher: "aes-256-cbc"`) with file mode `0o600` and flag `"wx"`, so it refuses to overwrite. It throws on an empty passphrase.
  - CLI: `node dist/index.js keygen --out <path> [--env <path>] [--client-id <id>]`. The passphrase comes from `CT_GROUPS_MACHINE_CLIENT_KEY_PWD`, loaded from `--env` if given. The command prints the client id (default `ct-radius`), `entries:read`, and the public key for the extension's access page, and exits 0. `index.ts` checks `process.argv[2] === "keygen"` and runs a separate commander `Command`. Otherwise everything behaves as today: root `--config` and `--username` stay required, and the FreeRADIUS line is unchanged.
  - Choice in this plan: no interactive prompt. The design allows one; the env var covers the Docker setup.

- [ ] **Step 1: Write the failing tests**

`keygen.test.ts`, using a temp dir:
- the written key loads with `loadMachineKey(path, pass)`;
- the returned `publicKey` equals `publicKeyBase64Url` of the loaded key;
- `fs.statSync(path).mode & 0o777` is `0o600`;
- a second call on the same path throws and leaves the file unchanged;
- an empty passphrase throws.

`index.test.ts`: `keygen` with `--out` in a temp dir and the env var set prints a line containing the public key. The existing authorize tests stay green.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run tests/keygen.test.ts tests/index.test.ts`
Expected: FAIL with "Cannot find module …/keygen".

- [ ] **Step 3: Implement**

Write `keygen.ts` and the dispatch in `index.ts`.

- [ ] **Step 4: Run the full suite**

Run: `npx vitest run && npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add typescript/src/keygen.ts typescript/src/index.ts typescript/tests/keygen.test.ts typescript/tests/index.test.ts
git commit -m "CLI: keygen creates the machine client key for the ct-pass-store backend"
```

---

### Task 7: Setup files and docs

**Files:**
- Modify: `setup/config.json`, `setup/config-reference.jsonc` (new `ct-groups.credentials` fields, with comments: `backendUrl` must equal `settings.backendUrl` in ct-pass-store; client id as registered)
- Modify: `setup/var.env` (`CT_GROUPS_MACHINE_CLIENT_KEY_PWD="…"`)
- Modify: `setup/set-permissions.sh` (`machine-client.pem` in `READONLY_FILES`), `setup/generate-necessary-files.sh` (next steps mention keygen), `setup/docker-compose.yml` (mount `./machine-client.pem:/ct-radius/machine-client.pem`)
- Modify: `docs/setup.md`, `docs/ct-groups.md`, `README.md` (wherever "Read Access User" or a direct `passwordStore` read is described)

- [ ] **Step 1: Update the setup files**

The shipped `setup/config.json` must load. Check with a throwaway test or one-off script that runs it through `CtGroupsConfigSchema` with dummy env values, then delete it.

- [ ] **Step 2: Update `docs/setup.md`**

- Replace "Add this user as a Read Access User" with the machine-client registration: run `keygen` inside the container (`docker compose run --rm ct-radius-server node /ct-radius/dist/index.js keygen --out /ct-radius/machine-client.pem --env /ct-radius/var.env`, with the target file mounted writable for that run), then add the client on ct-pass-store's access page with id, name, public key and `entries:read`.
- State that the ct-radius ChurchTools account needs no rights on ct-pass-store's categories any more.
- Add the rollout order from design 5.5.
- Add the requirements: clocks in sync (NTP), and `backendUrl` equal to `settings.backendUrl`.

- [ ] **Step 3: Update `docs/ct-groups.md`**

- Document the new fields and the env var.
- Document what `entry-not-found`, `person-not-found` and other errors do (reject; errors logged with status, type, title and detail).
- Document the 15-minute cache and its consequences, copied from design 5.1: lockout delay, guests past their end date, a wrong password clears the entry, the cache is empty after a restart, and the cleartext password stays in FreeRADIUS's memory.

- [ ] **Step 4: Verify**

Run: `grep -rn -i "read access user\|readAccessUsers\|passwordStore" README.md docs setup`
Expected: no hits outside historical context.
Then run: `cd typescript && npx vitest run`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add setup docs README.md
git commit -m "Docs and setup: machine-client registration, backend URL, answer cache"
```
