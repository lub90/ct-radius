import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { publicKeyBase64Url } from "../../../src/core/modules/ct-groups/MachineToken.js";
import { knownSecrets, redact } from "./redact.js";

/**
 * ct-pass-store's backend on PHP's built-in server, as its contract sandbox interface describes it (backend/docs/
 * testing.md at the pinned commit, "Contract sandbox (interface for ct-radius)"): `php -S 127.0.0.1:<port>
 * backend/tests/Sandbox/router.php` with `backend/public` as working directory and only the documented variables in
 * the environment. A fresh cache folder (logs go beside it) and JWT secret per start; machine-client key pairs are
 * made by the caller for this run and live in memory only. Ready: an unknown route answers 404. A 500 is a refused
 * start; its reason (stderr, naming the variable, never a value) is the error.
 */

const DIR_PREFIX = "ct-radius-sandbox-";
const liveDirs = new Set<string>();

export interface SandboxMachineClient {
  id: string;
  /** The private key stays with the caller; only the public half goes to the sandbox. */
  key: crypto.KeyObject;
  permissions: string[];
}

export interface SandboxOptions {
  /** The exported ct-pass-store tree (contains `backend/`). */
  sandboxDir: string;
  apiUrl: string;
  /**
   * The ChurchTools login token the backend reads the instance with. The run passes the admin's token: the backend's
   * own service user (ct-pass-store's `access.serviceUser`, created by its setup) has no token in contract.local.json,
   * and ct-radius' service user has no rights on ct-pass-store's categories any more.
   */
  apiToken: string;
  machineClients: SandboxMachineClient[];
  /** Overrides `requirePasswordForPasswordChange` in what the backend reads of the instance's settings value. */
  settings?: { categoryId: number; requirePasswordForPasswordChange: boolean };
}

export interface Sandbox {
  url: string;
  jwtSecret: string;
  stop(): Promise<void>;
}

/** The access.machineClients entries for the clients (public keys as `keygen` prints them for registration). */
export function machineClientEntries(clients: SandboxMachineClient[], today = new Date()): Record<string, unknown>[] {
  return clients.map((c) => ({
    id: c.id,
    name: `ct-radius contract test ${c.id}`,
    createdAt: today.toISOString().slice(0, 10),
    publicKeys: [publicKeyBase64Url(c.key)],
    permissions: c.permissions
  }));
}

/** The whole environment of the PHP process: the documented variables, `PATH`, nothing else (no inherited token). */
export function sandboxEnv(opts: SandboxOptions, cacheDir: string, jwtSecret: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH ?? "",
    PHP_CLI_SERVER_WORKERS: "4",
    CPS_SANDBOX_CACHE_DIR: cacheDir,
    CPS_SANDBOX_CT_API_URL: opts.apiUrl,
    CPS_SANDBOX_CT_API_TOKEN: opts.apiToken,
    CPS_SANDBOX_CORS_ORIGIN: "https://ct.example",
    // ct-radius never logs in users through the sandbox; the backend only needs a syntactically valid OAuth client
    CPS_SANDBOX_OAUTH_CLIENT_ID: "ct-radius-contract-dummy",
    CPS_SANDBOX_OAUTH_CLIENT_SECRET: crypto.randomBytes(24).toString("hex"),
    CPS_SANDBOX_JWT_SECRET: jwtSecret,
    CPS_SANDBOX_MACHINE_CLIENTS: JSON.stringify(machineClientEntries(opts.machineClients))
  };
  if (opts.settings) {
    env.CPS_SANDBOX_SETTINGS = JSON.stringify({ requirePasswordForPasswordChange: opts.settings.requirePasswordForPasswordChange });
    env.CPS_SANDBOX_SETTINGS_CATEGORY_ID = String(opts.settings.categoryId);
  }
  return env;
}

/** Lines of the PHP server's stderr that are not its request log (those are the router's refusal reasons). */
export function refusalReason(stderr: string): string {
  const lines = stderr
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "" && !/\b127\.0\.0\.1:\d+\b/.test(l) && !/Development Server .* started|Failed to poll event/.test(l))
    // "[pid] [date] message" → "message"
    .map((l) => l.replace(/^(\[[^\]]*\]\s*)+/, ""));
  return lines.slice(-5).join(" | ") || "no reason on stderr";
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

/** Folders of crashed runs (one contract run at a time, so none of them is in use), this user's only. */
function sweepStaleDirs(): void {
  const uid = process.getuid?.() ?? -1;
  for (const name of fs.readdirSync(os.tmpdir())) {
    if (!name.startsWith(DIR_PREFIX)) continue;
    const full = path.join(os.tmpdir(), name);
    if (liveDirs.has(full)) continue;
    try {
      const stat = fs.lstatSync(full);
      if (stat.isDirectory() && stat.uid === uid) fs.rmSync(full, { recursive: true, force: true });
    } catch {
      // left for the next run
    }
  }
}

/** `CT_CONTRACT_KEEP_SANDBOX_LOGS=1`: stop() keeps the logs in `.cache/sandbox-logs/<time>/` (gitignored). */
const KEEP_LOGS = process.env.CT_CONTRACT_KEEP_SANDBOX_LOGS === "1";
const KEPT_LOGS_DIR = path.resolve(import.meta.dirname, "../.cache/sandbox-logs");

/**
 * Copies the sandbox's `logs/` folder and the PHP server's stderr into `target` (mode 700, files 600), every line
 * redacted with `secrets`. For debugging a failed run; the folder is deleted by hand.
 */
export function keepSandboxLogs(dir: string, stderr: string, target: string, secrets: readonly string[]): void {
  fs.mkdirSync(target, { recursive: true, mode: 0o700 });
  fs.chmodSync(target, 0o700);
  const write = (file: string, text: string) => fs.writeFileSync(file, redact(text, secrets), { mode: 0o600 });
  const copy = (from: string, to: string) => {
    for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
      const src = path.join(from, entry.name);
      const dst = path.join(to, entry.name);
      if (entry.isDirectory()) {
        fs.mkdirSync(dst, { mode: 0o700 });
        copy(src, dst);
      } else if (entry.isFile()) write(dst, fs.readFileSync(src, "utf8"));
    }
  };
  const logs = path.join(dir, "logs");
  if (fs.existsSync(logs)) copy(logs, target);
  write(path.join(target, "php-server-stderr.log"), stderr);
}

export async function startSandbox(opts: SandboxOptions): Promise<Sandbox> {
  const backendDir = path.join(opts.sandboxDir, "backend");
  const port = await freePort();
  sweepStaleDirs();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), DIR_PREFIX));
  liveDirs.add(dir);
  fs.mkdirSync(path.join(dir, "cache"), { mode: 0o700 });
  fs.mkdirSync(path.join(dir, "logs"), { mode: 0o700 });
  const jwtSecret = crypto.randomBytes(32).toString("hex");
  const url = `http://127.0.0.1:${port}`;

  let stderr = "";
  const child: ChildProcess = spawn("php", ["-S", `127.0.0.1:${port}`, path.join(backendDir, "tests/Sandbox/router.php")], {
    env: sandboxEnv(opts, path.join(dir, "cache"), jwtSecret),
    cwd: path.join(backendDir, "public"),
    stdio: ["ignore", "ignore", "pipe"]
  });
  // Kept in memory (the last 8 KiB, 1 MiB when the logs are kept) for the refusal reason; never printed as is.
  const keep = KEEP_LOGS ? 1 << 20 : 8192;
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr = (stderr + chunk.toString("utf8")).slice(-keep);
  });

  // If the test process ends without stop() (Ctrl-C, a crash), the server must not keep running with the token.
  const onExit = () => {
    if (child.exitCode === null) child.kill("SIGKILL");
    fs.rmSync(dir, { recursive: true, force: true });
  };
  const onSignal = (signal: NodeJS.Signals) => {
    onExit();
    removeHooks();
    process.kill(process.pid, signal);
  };
  const removeHooks = () => {
    process.removeListener("exit", onExit);
    process.removeListener("SIGINT", onSignal);
    process.removeListener("SIGTERM", onSignal);
  };
  process.once("exit", onExit);
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  const stop = async (): Promise<void> => {
    removeHooks();
    if (child.exitCode === null) {
      const exited = new Promise((r) => child.once("exit", r));
      child.kill("SIGTERM");
      await Promise.race([exited, new Promise((r) => setTimeout(r, 3000))]);
      if (child.exitCode === null) child.kill("SIGKILL");
    }
    child.stderr?.destroy();
    if (KEEP_LOGS) {
      try {
        const target = path.join(KEPT_LOGS_DIR, `${new Date().toISOString().replace(/[:.]/g, "-")}-${port}`);
        keepSandboxLogs(dir, stderr, target, [...knownSecrets(), opts.apiToken, jwtSecret, opts.apiUrl]);
        console.info(`[contract] sandbox logs kept in tests/contract/.cache/sandbox-logs/${path.basename(target)}`);
      } catch (e) {
        console.info(`[contract] keeping the sandbox logs failed (${(e as Error)?.name ?? "error"})`);
      }
    }
    // The cache and logs hold person ids and signed records of this run only.
    fs.rmSync(dir, { recursive: true, force: true });
    liveDirs.delete(dir);
  };

  let last = "no answer";
  for (let i = 0; i < 50; i++) {
    if (child.exitCode !== null) {
      await stop();
      throw new Error(`The backend sandbox exited with code ${child.exitCode} before it was ready: ${refusalReason(stderr)}`);
    }
    try {
      const r = await fetch(`${url}/v1/no-such-route`);
      await r.arrayBuffer();
      if (r.status === 404) return { url, jwtSecret, stop };
      if (r.status === 500) {
        // give the reason a moment to reach us
        await new Promise((r) => setTimeout(r, 200));
        await stop();
        throw new Error(`The backend sandbox refused to start: ${refusalReason(stderr)}`);
      }
      last = `HTTP ${r.status}`;
    } catch (e) {
      if (e instanceof Error && e.message.startsWith("The backend sandbox")) throw e;
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  await stop();
  throw new Error(`The backend sandbox did not start within 5 s (${last}).`);
}

/** A user token as `POST /v1/auth/token` issues it (ct-pass-store's `UserTokens`; claims as `BackendSandbox.mintToken`). */
export function mintUserToken(jwtSecret: string, personId: number, username: string, lifetime = 300): string {
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    iss: "ctpassstore-backend",
    aud: "ctpassstore-api",
    sub: String(personId),
    username,
    admin: false,
    iat: now,
    nbf: now,
    exp: now + lifetime,
    jti: crypto.randomBytes(16).toString("hex")
  };
  const part = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const unsigned = `${part({ typ: "JWT", alg: "HS256" })}.${part(claims)}`;
  return `${unsigned}.${crypto.createHmac("sha256", jwtSecret).update(unsigned).digest("base64url")}`;
}

/**
 * A `fetch` for `vi.stubGlobal`: requests below `backendUrl` go to the sandbox (same path below the base, headers
 * and options kept); any other request to the backend's origin is refused, so the deployed backend is never called.
 * Everything else goes to `realFetch`.
 */
export function routedFetch(backendUrl: string, sandboxUrl: string, realFetch: typeof fetch): typeof fetch {
  const base = backendUrl.replace(/\/+$/, "");
  const origin = new URL(base).origin;
  return async (input, init) => {
    const href = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (href.startsWith(`${base}/`)) return realFetch(`${sandboxUrl}${href.slice(base.length)}`, init);
    if (new URL(href).origin === origin) throw new Error("refused: a request to the backend's origin outside its base URL");
    return realFetch(input, init);
  };
}

/** `GET /v1/entries/{id}` as a machine client, through `fetchImpl`: the status and problem slug. */
export async function probeEntry(
  fetchImpl: typeof fetch,
  backendUrl: string,
  token: string,
  personId: number
): Promise<{ status: number; slug?: string }> {
  const r = await fetchImpl(`${backendUrl.replace(/\/+$/, "")}/v1/entries/${personId}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" }
  });
  let body: unknown;
  try {
    body = await r.json();
  } catch {
    body = undefined;
  }
  const type = (body as { type?: unknown } | undefined)?.type;
  const slug = typeof type === "string" ? type.slice(type.lastIndexOf("#") + 1) : undefined;
  return slug !== undefined ? { status: r.status, slug } : { status: r.status };
}
