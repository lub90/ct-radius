// Guards of the leak sweep (docs/security/leak-sweep.md): one `it` per row marked "possible" there. Each runs the real
// code path against the HTTPS fakes with sentinel values and checks that no secret reaches a log, an error, the
// command output or a file another user can read.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { authenticateUser } from "../../src/authenticateUser.js";
import { CtAuthProvider } from "../../src/core/CtAuthProvider.js";
import { createChurchToolsClient } from "../../src/core/churchtoolsSetup.js";
import { CtGuestsModule } from "../../src/core/modules/ct-guests/CtGuestsModule.js";
import { loadGuestsSnapshot } from "../../src/core/modules/ct-guests/loadGuestsSnapshot.js";
import { runKeygen } from "../../src/keygen.js";
import { runRefresh } from "../../src/refresh.js";
import { startFakeServices, type FakeServices } from "../e2e/fakeServices.js";
import { FakeChurchTools } from "../fakes/FakeChurchTools.js";
import { makeTestCa, trustTestCa } from "../fakes/testCa.js";
import { expectNoSecret, expectNoSecretInError, memoryPino } from "../helpers/leakCheck.js";

const repoDir = path.resolve(__dirname, "..", "..", "..");
const ENV_NAMES = [
  "CT_SERVER_URL",
  "CT_API_TOKEN",
  "CT_GROUPS_PRIVATE_DECRYPTION_KEY_PWD",
  "CT_GROUPS_MACHINE_CLIENT_KEY_PWD",
  "CT_RADIUS_PRIVATE_SERVER_KEY_PWD"
];
/** ct-radius loads its env file into process.env (without overriding): every case starts without one. */
const clearEnv = () => {
  for (const n of ENV_NAMES) delete process.env[n];
};
const sentinel = (name: string) => `SENTINEL-${name}-${crypto.randomBytes(6).toString("hex")}`;
const tempDir = (prefix: string) => fs.mkdtempSync(path.join(os.tmpdir(), `ct-radius-leak-${prefix}-`));

/** Collects everything written through console.* while `fn` runs; stdout (console.log) separately. */
async function captureConsole<T>(fn: () => Promise<T>): Promise<{ result: T; stdout: string; all: string }> {
  const stdout: string[] = [];
  const all: string[] = [];
  const spies = (["log", "error", "warn", "info", "debug"] as const).map((m) =>
    vi.spyOn(console, m).mockImplementation((...args: unknown[]) => {
      const line = args.map(String).join(" ");
      if (m === "log") stdout.push(line);
      all.push(line);
    })
  );
  try {
    const result = await fn();
    return { result, stdout: stdout.join("\n"), all: all.join("\n") };
  } finally {
    for (const s of spies) s.mockRestore();
  }
}

afterEach(clearEnv);

describe("the leak check itself", () => {
  it("catches the secret, Login <secret>, Bearer <secret> and an Authorization header", () => {
    const s = "SENTINEL-self-check";
    for (const leaked of [`x ${s} y`, `Login ${s}`, `Bearer ${s}`, `{"Authorization":"x"}`, "authorization: x"]) {
      expect(() => expectNoSecret(leaked, [s], "self-check")).toThrow();
    }
    expect(() => expectNoSecret("Login failed for user anna", [s], "self-check")).not.toThrow();
  });
});

describe("login against the fakes (ct-groups with the ct-pass-store backend)", () => {
  let dir: string;
  let services: FakeServices;
  let restore: () => void;
  let secrets: Record<string, string>;
  let anna: string;
  const config = () => path.join(dir, "config.json");
  const env = () => path.join(dir, ".env");

  beforeAll(async () => {
    dir = tempDir("login");
    services = await startFakeServices(dir);
    restore = trustTestCa(fs.readFileSync(path.join(dir, "ca.pem"), "utf8"));
    secrets = JSON.parse(fs.readFileSync(path.join(dir, "sentinels.json"), "utf8")).secrets;
    anna = JSON.parse(fs.readFileSync(path.join(dir, "seed.json"), "utf8")).users.anna.username;
  });
  afterAll(async () => {
    await services?.stop();
    restore?.();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** One login through authenticateUser (what FreeRADIUS runs): exit code, stdout, console output, pino output. */
  async function login(username: string, envPath = env()) {
    clearEnv();
    const { logger, text } = memoryPino();
    const started = Date.now();
    const { result, stdout, all } = await captureConsole(() => authenticateUser(config(), envPath, username, logger));
    return { code: result, stdout, console: all, log: text(), ms: Date.now() - started };
  }

  /** The error CtAuthProvider.authorize throws for this login (the object authenticateUser would log). */
  async function thrown(username: string, envPath = env()): Promise<unknown> {
    clearEnv();
    const { logger } = memoryPino();
    const error = await new CtAuthProvider(config(), envPath, logger).authorize(username).then(
      () => undefined,
      (e: unknown) => e
    );
    expect(error, "the login was expected to fail").toBeDefined();
    return error;
  }

  /** The tokens sent to the backend since `from` (without the "Bearer " prefix). */
  const tokensSince = (from: number) =>
    services.backend.seenAuthorizations().slice(from).map((h) => (h ?? "").replace(/^Bearer /, "")).filter((t) => t !== "");

  it("the password reaches only the FreeRADIUS reply, never a log", async () => {
    const from = services.backend.seenAuthorizations().length;
    const r = await login(anna);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain(`Cleartext-Password := "${secrets.annaPassword}"`);
    const others = Object.entries(secrets).filter(([n]) => n !== "annaPassword").map(([, v]) => v);
    const tokens = tokensSince(from);
    expect(tokens.length, "the login sent a Bearer token").toBeGreaterThan(0);
    expectNoSecret(r.stdout, [...others, ...tokens], "stdout");
    expectNoSecret(r.log + r.console.replace(r.stdout, ""), [...Object.values(secrets), ...tokens], "log");
  });

  it("backend failure leaks no Bearer token", { timeout: 40_000 }, async () => {
    const modes: [string, () => void][] = [
      ["500", () => services.backend.forceProblem("internal-error")],
      ["401", () => services.backend.forceProblem("invalid-token")],
      ["stall", () => (services.backend.stalled = true)]
    ];
    try {
      for (const [mode, set] of modes) {
        services.backend.forceProblem(undefined);
        services.backend.stalled = false;
        set();
        const from = services.backend.seenAuthorizations().length;
        const error = await thrown(anna);
        const r = await login(anna);
        const tokens = tokensSince(from);
        expect(tokens.length, `${mode}: the backend saw the Bearer token`).toBeGreaterThan(0);
        const all = [...Object.values(secrets), ...tokens];
        expectNoSecretInError(error, all, `${mode}: thrown error`);
        expect(r.code, mode).toBe(1);
        expect(r.stdout, `${mode}: RadiusResponse`).toBe("Auth-Type := Reject");
        expectNoSecret(r.log, all, `${mode}: pino output`);
        expectNoSecret(r.console, all, `${mode}: console`);
        expect(r.log, `${mode}: the failure is logged`).toMatch(/Backend https:\/\/127\.0\.0\.1:\d+ (answered|did not answer)/);
        // FreeRADIUS kills a login after 10 s; the backend client gives up after 3 s
        expect(r.ms, `${mode}: rejected within the time limit`).toBeLessThan(8000);
      }
    } finally {
      services.backend.forceProblem(undefined);
      services.backend.stalled = false;
    }
  });

  it("a password ct-radius cannot pass on is refused without echoing it", async () => {
    const unsafe = `${sentinel("unsafe-pw")}"\nAuth-Type := Accept`;
    const set = async (password: string) => {
      const res = await fetch(`${services.controlUrl}/set-password`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ personId: 101, password })
      });
      expect(res.status).toBe(200);
    };
    const long = sentinel("long-pw").padEnd(257, "x");
    try {
      for (const [password, parts, reason] of [
        [unsafe, [unsafe, unsafe.split('"')[0]!], /unsafe characters/],
        [long, [long, long.slice(0, 20)], /longer than 256 characters/]
      ] as const) {
        await set(password);
        const r = await login(anna);
        expect(r.code).toBe(1);
        expect(r.stdout).toBe("Auth-Type := Reject");
        expect(r.log).toMatch(reason);
        expectNoSecret(r.log + r.console, [...parts], "refused password");
      }
    } finally {
      await set(secrets.annaPassword!);
    }
  });

  it("key load errors never print a passphrase", async () => {
    const original = fs.readFileSync(env(), "utf8");
    const wrongMachine = sentinel("wrong-machine-pwd");
    const wrongDecryption = sentinel("wrong-decryption-pwd");
    const cases: [string, string, RegExp][] = [
      ["machine key", original.replace(/^CT_GROUPS_MACHINE_CLIENT_KEY_PWD=.*$/m, `CT_GROUPS_MACHINE_CLIENT_KEY_PWD="${wrongMachine}"`), /cannot be decrypted/],
      ["decryption key", original.replace(/^CT_GROUPS_PRIVATE_DECRYPTION_KEY_PWD=.*$/m, `CT_GROUPS_PRIVATE_DECRYPTION_KEY_PWD="${wrongDecryption}"`), /Failed to load private key/]
    ];
    const all = [...Object.values(secrets), wrongMachine, wrongDecryption];
    for (const [what, text, expected] of cases) {
      const envPath = path.join(dir, `wrong-${what.replace(" ", "-")}.env`);
      fs.writeFileSync(envPath, text, { mode: 0o600 });
      expectNoSecretInError(await thrown(anna, envPath), all, `${what}: thrown error`);
      const r = await login(anna, envPath);
      expect(r.code, what).toBe(1);
      expect(r.stdout, what).toBe("Auth-Type := Reject");
      expect(r.log, what).toMatch(expected);
      expectNoSecret(r.log + r.console, all, what);
    }
  });
});

describe("guests from ChurchTools", () => {
  const TOKEN = sentinel("ct-token");
  const VALID_PW = sentinel("guest-pw");
  let ct: FakeChurchTools;
  let restore: () => void;
  let dir: string;

  beforeAll(async () => {
    const ca = makeTestCa();
    restore = trustTestCa(ca.caPem);
    ct = await FakeChurchTools.start({ caServer: ca.serverOptions(["127.0.0.1"]), token: TOKEN });
    ct.addModule("ctradius", 7);
    ct.addCategory(7, { id: 71, shorty: "guests", name: "guests" });
    const day = 24 * 60 * 60 * 1000;
    const valid = { from: new Date(Date.now() - day).toISOString(), to: new Date(Date.now() + day).toISOString() };
    ct.setValues(7, 71, [
      { id: 711, value: JSON.stringify({ username: "guest-ok", password: VALID_PW, valid }) },
      { id: 712, value: '{"username":"g1","password":"SENTINEL-pw' },
      // V8 quotes the input around an unexpected token in its message
      { id: 713, value: '{"username":"g1","password":SENTINEL-pw2}' }
    ]);
    dir = tempDir("guests");
  });
  afterAll(async () => {
    await ct.stop();
    restore();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("skipped guest value is logged by id only", async () => {
    const { logger, text } = memoryPino();
    const client = createChurchToolsClient(ct.url, TOKEN, 5000);
    const snapshot = await loadGuestsSnapshot(client, logger, { allowedVlans: [], vlansRequired: false });
    expect(Object.keys(snapshot.entries)).toEqual(["guest-ok"]);
    const log = text();
    expect(() => JSON.parse('{"username":"g1","password":SENTINEL-pw2}'), "V8's own message quotes the value").toThrow(/SENTINEL-p/);
    expect(log).toMatch(/Guest record id 712 is invalid and skipped/);
    expect(log).toMatch(/Guest record id 713 is invalid and skipped/);
    expect(log).not.toContain('"g1');
    expect(log).not.toContain('\\"g1');
    expectNoSecret(log, ["SENTINEL-p", VALID_PW, TOKEN], "skip warning");
  });

  it("the guest cache, which holds the guest passwords, is readable by its owner only", async () => {
    const run = async (cachePath: string) => {
      const { logger } = memoryPino();
      const client = createChurchToolsClient(ct.url, TOKEN, 5000);
      await new CtGuestsModule(client, { cachePath, vlansRequired: false }, logger).refresh();
      expect(fs.readFileSync(cachePath).includes(Buffer.from(VALID_PW)), "the snapshot holds the password").toBe(true);
      return fs.statSync(cachePath).mode & 0o777;
    };
    const previous = process.umask(0o022);
    try {
      // a new cache file
      expect(await run(path.join(dir, "new-guest-cache.sqlite"))).toBe(0o600);
      // a cache file an earlier version left readable for everyone
      const old = path.join(dir, "old-guest-cache.sqlite");
      fs.writeFileSync(old, "", { mode: 0o644 });
      fs.chmodSync(old, 0o644);
      expect(await run(old)).toBe(0o600);
    } finally {
      process.umask(previous);
    }
  });
});

describe("keygen", () => {
  it("keygen output never contains the private key or passphrase", async () => {
    const dir = tempDir("keygen");
    try {
      const passphrase = sentinel("keygen-passphrase");
      const envPath = path.join(dir, ".env");
      fs.writeFileSync(envPath, `CT_GROUPS_MACHINE_CLIENT_KEY_PWD="${passphrase}"\n`, { mode: 0o600 });
      const out = path.join(dir, "machine-client.pem");

      clearEnv();
      const first = await captureConsole(() => runKeygen(["--out", out, "--env", envPath]));
      expect(first.result).toBe(0);
      expect(first.stdout).toMatch(/Public key: {2}[A-Za-z0-9_-]{43}/);
      expect(fs.statSync(out).mode & 0o777).toBe(0o600);

      const pem = fs.readFileSync(out, "utf8");
      const pemLines = pem.split("\n").filter((l) => l.length >= 16 && !l.startsWith("-----"));
      const jwk = crypto.createPrivateKey({ key: pem, passphrase }).export({ format: "jwk" });
      const secrets = [passphrase, ...pemLines, jwk.d as string];

      clearEnv();
      const again = await captureConsole(() => runKeygen(["--out", out, "--env", envPath]));
      expect(again.result, "refuses to overwrite").toBe(1);

      for (const [name, r] of [["first run", first], ["refused run", again]] as const) {
        expect(r.all, name).not.toMatch(/PRIVATE KEY/);
        expectNoSecret(r.all, secrets, name);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("config errors", () => {
  it("config errors never print a secret value", async () => {
    const dir = tempDir("config");
    try {
      const s = {
        apiToken: sentinel("api-token"),
        decryptionPwd: sentinel("decryption-pwd"),
        machinePwd: sentinel("machine-pwd"),
        inConfig: sentinel("in-config"),
        other: sentinel("other")
      };
      const envText = [
        `CT_SERVER_URL="https://ct.test.invalid"`,
        `CT_API_TOKEN="${s.apiToken}"`,
        `CT_GROUPS_PRIVATE_DECRYPTION_KEY_PWD="${s.decryptionPwd}"`,
        `CT_GROUPS_MACHINE_CLIENT_KEY_PWD="${s.machinePwd}"`,
        ""
      ].join("\n");
      const groups = (credentials: Record<string, unknown> = {}) => ({
        wifiAccessGroups: [10],
        pathToCacheFile: path.join(dir, "groups.sqlite"),
        credentials: {
          usernameFieldName: "cmsUserId",
          pathToPrivateDecryptionKey: path.join(dir, "decryption.pem"),
          backendUrl: "https://backend.test.invalid",
          pathToMachineClientKey: path.join(dir, "machine-client.pem"),
          ...credentials
        }
      });
      const base = { allowRequestedVlan: true, vlanSeparator: "#", modules: ["ct-groups"] };
      const cases: [string, string | object, string?][] = [
        ["not JSON", `{ "allowRequestedVlan": true, "apiToken": "${s.inConfig}", `],
        ["backendConfig in the JSON", { ...base, backendConfig: { serverUrl: "https://ct.test.invalid", apiToken: s.inConfig }, "ct-groups": groups() }],
        ["apiToken in ct-groups", { ...base, "ct-groups": groups({ apiToken: s.inConfig }) }],
        ["privateDecryptionKeyPassword in ct-groups", { ...base, "ct-groups": groups({ privateDecryptionKeyPassword: s.inConfig }) }],
        ["machineClientKeyPassword in ct-groups", { ...base, "ct-groups": groups({ machineClientKeyPassword: s.inConfig }) }],
        ["schema errors at the top", { allowRequestedVlan: s.inConfig, vlanSeparator: 7, modules: [s.other] }],
        ["credentials in backendUrl, invalid client id", { ...base, "ct-groups": groups({ backendUrl: `https://user:${s.inConfig}@backend.test.invalid`, machineClientId: s.other }) }],
        ["serverUrl not https", { ...base, "ct-groups": groups() }, envText.replace("https://ct.test.invalid", `http://${s.other}.invalid`)],
        ["env token empty", { ...base, "ct-groups": groups() }, envText.replace(`CT_API_TOKEN="${s.apiToken}"`, 'CT_API_TOKEN=""')]
      ];
      const all = Object.values(s);
      for (const [name, cfg, envOverride] of cases) {
        const configPath = path.join(dir, "config.json");
        const envPath = path.join(dir, ".env");
        fs.writeFileSync(configPath, typeof cfg === "string" ? cfg : JSON.stringify(cfg));
        fs.writeFileSync(envPath, envOverride ?? envText, { mode: 0o600 });

        clearEnv();
        let error: unknown;
        try {
          new CtAuthProvider(configPath, envPath, memoryPino().logger);
        } catch (e) {
          error = e;
        }
        expect(error, `${name}: refused`).toBeInstanceOf(Error);
        expect((error as Error).message, name).toMatch(/Invalid configuration|must not be defined|invalid JSON|must use https|must start with https/);
        expectNoSecretInError(error, all, `${name}: error`);

        clearEnv();
        const { logger, text } = memoryPino();
        const login = await captureConsole(() => authenticateUser(configPath, envPath, "anna", logger));
        expect(login.result, `${name}: login`).toBe(1);
        expect(login.stdout, name).toBe("Auth-Type := Reject");
        expectNoSecret(text() + login.all, all, `${name}: login output`);

        clearEnv();
        const logPath = path.join(dir, "refresh.log");
        fs.rmSync(logPath, { force: true });
        const refresh = await captureConsole(() => runRefresh(["--config", configPath, "--env", envPath, "--log", logPath]));
        expect(refresh.result, `${name}: refresh`).toBe(1);
        const refreshLog = fs.readFileSync(logPath, "utf8");
        expect(refreshLog, name).toMatch(/refresh failed/);
        expectNoSecret(refreshLog + refresh.all, all, `${name}: refresh output`);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("setup scripts", () => {
  it("generate-necessary-files.sh writes .env and clients.conf for the owner only", () => {
    const dir = tempDir("setup");
    try {
      // with the usual umask 022, under which a plain copy is readable for everyone
      const script = path.join(repoDir, "setup", "generate-necessary-files.sh");
      const r = spawnSync("bash", ["-c", 'umask 022 && exec bash "$0"', script], {
        input: `${dir}\n`,
        encoding: "utf8",
        env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: dir }
      });
      expect(r.status, r.stderr).toBe(0);
      for (const f of [".env", "clients.conf"]) {
        const mode = fs.statSync(path.join(dir, f)).mode & 0o777;
        expect(mode & 0o077, `${f} has mode ${mode.toString(8)}`).toBe(0);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("shipped FreeRADIUS configs, Docker files and scripts", () => {
  const read = (rel: string) => fs.readFileSync(path.join(repoDir, rel), "utf8");
  const tracked = (dir: string): string[] =>
    fs.readdirSync(path.join(repoDir, dir), { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? tracked(path.join(dir, e.name)) : [path.join(dir, e.name)]
    );
  // The changes of the package's radiusd.conf: the number of threads, no proxying, Message-Authenticator required
  const RADIUSD_CONF_LINES = [
    String.raw`RUN sed -i -E 's/^(\s*max_servers = )[0-9]+$/\18/' /etc/freeradius/3.0/radiusd.conf` + " \\",
    String.raw`    && grep -qE '^\s*max_servers = 8$' /etc/freeradius/3.0/radiusd.conf`,
    String.raw`RUN sed -i -E -e 's/^(proxy_requests\s*= )yes$/\1no/' -e '/^\$INCLUDE proxy\.conf$/d' /etc/freeradius/3.0/radiusd.conf` + " \\",
    String.raw`    && grep -qE '^proxy_requests\s*= no$' /etc/freeradius/3.0/radiusd.conf && ! grep -qE '^\s*\$INCLUDE proxy' /etc/freeradius/3.0/radiusd.conf`,
    String.raw`RUN sed -i -E 's/^(\s*require_message_authenticator = )auto$/\1yes/' /etc/freeradius/3.0/radiusd.conf` + " \\",
    String.raw`    && grep -qE '^\s*require_message_authenticator = yes$' /etc/freeradius/3.0/radiusd.conf`
  ];
  const radiusConfigs = ["default", "inner-tunnel", "eap", "ct_answer_cache", "ct_login_counters", "ct_login_limits", "ct_login_log", "ct_login_result"].map((f) => `freeradius-configs/${f}`);
  const scripts = [...tracked("setup"), ...tracked("docker"), ...tracked("scripts")].filter((f) => f.endsWith(".sh"));
  const dockerfiles = tracked("docker").filter((f) => path.basename(f) === "Dockerfile");
  const code = (text: string) => text.split("\n").map((l) => l.replace(/#.*$/, ""));

  const LOGIN_LOG = "freeradius-configs/ct_login_log";

  it("the line per login holds only the result, the device, the access point and the username", () => {
    const expansions = (text: string) => [...text.matchAll(/%\{(?!%)([^{}:]+(?::[A-Z][^{}:]*)?)/g)].map((m) => m[1]);
    const log = code(read(LOGIN_LOG)).join("\n");
    expect(log.match(/\blinelog\b/g)).toHaveLength(1);
    expect(log.match(/^\s*(format|messages|reference)\b.*/gm)).toEqual([
      '    format = "%t : Auth: Login %{control:Ct-Login-Result}: device %{control:Ct-Login-Device}, access point %{control:Ct-Login-Ap}, user \'%{escape:%{User-Name}}\'"'
    ]);
    // What the configs put into these attributes
    const allowed = [
      "escape", "control:Ct-Login-Reason", "outer.request:Calling-Station-Id", "outer.request:Called-Station-Id",
      "outer.request:Packet-Src-IP-Address", "Calling-Station-Id", "Called-Station-Id", "Packet-Src-IP-Address"
    ];
    let assignments = 0;
    for (const f of radiusConfigs) {
      for (const line of code(read(f)).filter((l) => /&Ct-Login-(Result|Reason|Device|Ap)\b/.test(l) && !/!\* ANY/.test(l))) {
        assignments++;
        expect(line, f).toMatch(/&Ct-Login-\w+ := "[^"`]*"\s*$/);
        // What a device or access point sends is escaped, so it can't start a new line or look like another field
        for (const x of line.match(/%\{%\{[^{}]*(Calling|Called)-Station-Id\}/g) ?? []) expect(line, f).toContain(`%{escape:${x}`);
        for (const x of expansions(line)) expect(allowed, `${f}: ${line.trim()}`).toContain(x);
      }
    }
    expect(assignments).toBeGreaterThan(10);
  });

  it("switch on no password logging", () => {
    expect(scripts.length).toBeGreaterThan(3);
    // FreeRADIUS: no auth_goodpass/auth_badpass, linelog only for the line per login, no xlat of a password; detail only for accounting
    for (const f of radiusConfigs) {
      const lines = code(read(f));
      const stack: string[] = [];
      lines.forEach((line, i) => {
        const where = `${f}:${i + 1}`;
        expect(line, where).not.toMatch(/auth_(goodpass|badpass)/);
        if (f !== LOGIN_LOG) expect(line, where).not.toMatch(/\blinelog\b/);
        expect(line, where).not.toMatch(/%\{[^}]*(Cleartext-Password|NT-Password|User-Password|MS-CHAP|CHAP-|EAP-Message)/i);
        if (/^\s*detail\s*$/.test(line)) expect(stack, `${where}: detail outside accounting`).toContain("accounting");
        for (const m of line.matchAll(/([A-Za-z][\w.-]*)?\s*\{|\}/g)) {
          if (m[0] === "}") stack.pop();
          else stack.push(m[1] ?? "");
        }
      });
    }
    // Docker: FreeRADIUS runs without debug output and with the package's radiusd.conf (only the lines above changed)
    const compose = read("setup/docker-compose.yml");
    for (const f of [...dockerfiles, "setup/docker-compose.yml"]) {
      code(read(f)).forEach((line, i) => {
        const where = `${f}:${i + 1}`;
        if (/^\s*(CMD|ENTRYPOINT|command:|entrypoint:)/.test(line)) {
          // -X / -x (debug) or any combined short flag with x, e.g. "-fX"
          expect(line, where).not.toMatch(/(^|["'\s,[])-[a-wyzA-WYZ]*[xX][a-zA-Z]*(?=["'\s,\]]|$)/);
        }
        if (!RADIUSD_CONF_LINES.includes(line)) expect(line, where).not.toMatch(/radiusd\.conf/);
      });
    }
    expect(compose).not.toMatch(/\bset -x\b/);
    // Scripts: no tracing, no echo of a secret variable
    for (const f of scripts) {
      const lines = code(read(f));
      lines.forEach((line, i) => {
        const where = `${f}:${i + 1}`;
        expect(line, where).not.toMatch(/\bset\s+-[a-z]*x|\bset\s+-o\s+xtrace|\b(ba)?sh\s+-[a-z]*x\b/);
        expect(line, where).not.toMatch(/\b(echo|printf)\b.*\$\{?[A-Z_]*(TOKEN|PWD|PASSWORD|SECRET|PASSPHRASE)/);
      });
    }
  });
});
