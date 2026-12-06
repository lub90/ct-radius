import { execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { createChurchToolsClient } from "../../../src/core/churchtoolsSetup.js";
import { generateMachineKey } from "../../../src/keygen.js";
import { Cleanup } from "./cleanup.js";
import { CtSession, InstancePrerequisiteError, TEMP_NAME, prepareInstance } from "./instance.js";
import { guarded, knownSecrets, redact, registerSecrets } from "./redact.js";
import { mintUserToken, probeEntry, routedFetch, startSandbox, type Sandbox } from "./sandbox.js";
import { ContractSetupError, TYPESCRIPT_DIR, loadContractEnv } from "./setup.js";
import { createMachineToken } from "../../../src/core/modules/ct-groups/MachineToken.js";

/**
 * Timings of the built CLI (`dist/index.js`, as the ct-radius-refresh service and FreeRADIUS' exec run it) against
 * the test instance: a full `refresh` with ct-groups and ct-guests, and logins on an answer-cache miss (a member with
 * a fresh snapshot, the run's guest, an unknown name). Only with `CT_CONTRACT_TIMING=1` (docs/testing.md, "Timings").
 *
 * Each CLI call is a child process with `--import timing-preload.mjs`, which routes the instance's `backendUrl` to
 * ct-pass-store's local sandbox (never the deployed backend) and counts the process's HTTP requests. The child's
 * environment holds only PATH and the preload's three variables; the ChurchTools token reaches it as in production
 * through its `--env` file, written (mode 600, in a mode-700 folder under $TMPDIR) for this run and deleted with it.
 *
 * The backend's entry for the first normal is encrypted with the instance's key, whose private half the run doesn't
 * have; ct-radius gets a generated key of the same size, so the member login fetches the entry, imports the key and
 * fails to decrypt (Reject). That costs what a successful decrypt costs (printed by the in-process comparison).
 * Assertions are sanity bounds only: the expected answers and request counts, and every login under FreeRADIUS'
 * 10 s limit. The numbers are printed (redacted), never asserted against a target.
 */
vi.setConfig({ testTimeout: 300_000, hookTimeout: 600_000 });

const ENABLED = process.env.CT_CONTRACT_TIMING === "1";
const RUNS = 5;
const MACHINE_CLIENT_ID = "ct-radius-timing";
const DIST_INDEX = path.join(TYPESCRIPT_DIR, "dist", "index.js");
const PRELOAD = path.join(import.meta.dirname, "timing-preload.mjs");
const DIR_PREFIX = "ct-radius-timing-";

const env = loadContractEnv();
const { backendUrl, settingsCategoryId, keyBytes } = inject("instance");
const cleanup = new Cleanup();
const realFetch = globalThis.fetch;
const lines: string[] = [];

interface Files {
  dir: string;
  config: string;
  envFile: string;
  stats: string;
  loginLog: string;
  refreshLog: string;
  decryptionKey: string;
  decryptionPass: string;
}
let files: Files | null = null;
let sandbox: Sandbox | null = null;

interface Request {
  t: number;
  kind: "ct" | "backend";
  method: string;
  path: string;
  /** From the request's start to its response headers. */
  ms?: number;
}
interface Run {
  ms: number;
  /** From spawn to the first byte on stdout (the answer FreeRADIUS reads). */
  answerMs: number;
  code: number | null;
  /** First line of stdout, classified; stdout itself (it can hold a password) is never kept. */
  answer: "reject" | "accept" | "challenge" | "other";
  startedAt: number;
  loadedAt: number;
  requests: Request[];
}

function classify(stdout: string): Run["answer"] {
  const first = stdout.split("\n", 1)[0] ?? "";
  if (first.startsWith("Auth-Type := Reject")) return "reject";
  if (first.startsWith("Auth-Type := Accept")) return "accept";
  if (first.startsWith("Cleartext-Password")) return "challenge";
  return "other";
}

/** Runs `node --import timing-preload.mjs dist/index.js <args>`; wall time from spawn to exit. */
const runCli = (args: string[]) => runNode(["--import", PRELOAD, DIST_INDEX, ...args]);

function runNode(nodeArgs: string[]): Promise<Run> {
  const f = files!;
  fs.rmSync(f.stats, { force: true });
  const childEnv = {
    PATH: process.env.PATH ?? "",
    CT_TIMING_BACKEND_URL: backendUrl,
    CT_TIMING_SANDBOX_URL: sandbox!.url,
    CT_TIMING_STATS_FILE: f.stats
  };
  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    const started = performance.now();
    const child = spawn(process.execPath, nodeArgs, { env: childEnv, cwd: f.dir, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let answerMs = NaN;
    child.stdout.on("data", (c: Buffer) => {
      if (stdout === "") answerMs = performance.now() - started;
      stdout += c.toString("utf8");
    });
    // stderr is drained, never printed (ChurchTools' client may warn there)
    child.stderr.on("data", () => {});
    child.once("error", reject);
    child.once("close", (code) => {
      const ms = performance.now() - started;
      let stats: { loadedAt: number; requests: Request[] } = { loadedAt: NaN, requests: [] };
      try {
        stats = JSON.parse(fs.readFileSync(f.stats, "utf8"));
      } catch {
        // reported as NaN / no requests
      }
      resolve({ ms, answerMs, code, answer: classify(stdout), startedAt, loadedAt: stats.loadedAt, requests: stats.requests });
    });
  });
}

const login = (username: string) => runCli(["--log", files!.loginLog, "--config", files!.config, "--env", files!.envFile, "--username", username]);

const ms = (n: number) => `${Math.round(n)} ms`;
function stats(values: number[]): string {
  const s = [...values].sort((a, b) => a - b);
  return `min ${ms(s[0]!)}, median ${ms(median(s))}, max ${ms(s[s.length - 1]!)}`;
}
const median = (values: number[]) => {
  const s = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (s.length === 0) return NaN;
  return s.length % 2 === 1 ? s[(s.length - 1) / 2]! : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2;
};
const count = (rs: Request[], kind: Request["kind"]) => rs.filter((r) => r.kind === kind).length;
/** `GET /groups/{id}/members ×2` style summary; ids replaced, no host, no query. */
function requestSummary(rs: Request[]): string {
  const byKey = new Map<string, number>();
  for (const r of rs) {
    const key = `${r.kind === "backend" ? "backend " : ""}${r.method} ${r.path.replace(/\/api(?=\/)/, "").replace(/\/\d+(?=\/|$)/g, "/{id}")}`;
    byKey.set(key, (byKey.get(key) ?? 0) + 1);
  }
  return [...byKey].map(([k, n]) => `${k} ×${n}`).join(", ") || "none";
}
// Labels avoid the word "ChurchTools" and "login <word>": the redaction would eat them (a `Login <token>` header).
function describeRuns(label: string, runs: Run[]): void {
  const first = runs[0]!;
  const rest = runs.slice(1);
  const perRun = (kind: Request["kind"]) => [...new Set(rest.map((r) => count(r.requests, kind)))].join("/");
  const backendMs = runs.flatMap((r) => r.requests.filter((q) => q.kind === "backend" && q.ms !== undefined).map((q) => q.ms!));
  lines.push(
    `${label}: answers ${[...new Set(runs.map((r) => r.answer))].join("/")}`,
    `  first: ${ms(first.ms)} to exit, answer on stdout at ${ms(first.answerMs)} (node start to preload ${ms(first.loadedAt - first.startedAt)}; CT requests ${count(first.requests, "ct")}, backend ${count(first.requests, "backend")})`,
    `  runs 2-${runs.length}: ${stats(rest.map((r) => r.ms))} to exit; answer on stdout median ${ms(median(rest.map((r) => r.answerMs)))} (CT requests per run ${perRun("ct")}, backend ${perRun("backend")})`,
    `  all ${runs.length}: ${stats(runs.map((r) => r.ms))}` +
      (backendMs.length > 0 ? `; backend request to response headers: ${stats(backendMs)}` : "")
  );
}

/** pino lines of a log file (`time` ISO, `msg`). */
function logLines(file: string): { time: number; msg: string }[] {
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, "utf8")
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((l) => {
      try {
        const j = JSON.parse(l);
        return { time: Date.parse(j.time), msg: String(j.msg ?? "") };
      } catch {
        return { time: NaN, msg: "" };
      }
    });
}

async function entryCall(method: "PUT" | "DELETE", box: Sandbox): Promise<Response> {
  const f = routedFetch(backendUrl, box.url, realFetch);
  return f(`${backendUrl}/v1/entries/${env.normal.id}`, {
    method,
    headers: {
      Authorization: `Bearer ${mintUserToken(box.jwtSecret, env.normal.id, env.normal.username)}`,
      Accept: "application/json",
      "Content-Type": "application/json"
    },
    body: "{}"
  });
}

describe.skipIf(!ENABLED)("timings of the built CLI against the test instance (CT_CONTRACT_TIMING=1)", () => {
  let groupId = 0;

  beforeAll(() =>
    guarded(async () => {
      // The built CLI, fresh from src (dist is gitignored and may be stale). Only PATH: no token reaches tsc.
      execFileSync(path.join(TYPESCRIPT_DIR, "node_modules/.bin/tsc"), ["-p", TYPESCRIPT_DIR], { env: { PATH: process.env.PATH ?? "" }, stdio: "ignore" });

      // The run's folder: config, .env (the service token, as production has it), keys, caches, logs.
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), DIR_PREFIX));
      fs.chmodSync(dir, 0o700);
      const removeDir = () => fs.rmSync(dir, { recursive: true, force: true });
      process.once("exit", removeDir);
      cleanup.add("timing folder (config, .env, keys, caches, logs) deleted", async () => {
        process.removeListener("exit", removeDir);
        removeDir();
      });
      const secret = () => crypto.randomBytes(24).toString("hex");
      const machinePass = secret();
      const decryptionPass = secret();
      registerSecrets(machinePass, decryptionPass);
      files = {
        dir,
        config: path.join(dir, "config.json"),
        envFile: path.join(dir, ".env"),
        stats: path.join(dir, "requests.json"),
        loginLog: path.join(dir, "authorize.log"),
        refreshLog: path.join(dir, "refresh.log"),
        decryptionKey: path.join(dir, "decryption.pem"),
        decryptionPass
      };

      // Keys: the machine client's (registered with the sandbox) and a decryption key of the instance key's size.
      const machineKeyFile = path.join(dir, "machine-client.pem");
      generateMachineKey(machineKeyFile, machinePass);
      const machineKey = crypto.createPrivateKey({ key: fs.readFileSync(machineKeyFile, "utf8"), passphrase: machinePass });
      const rsa = crypto.generateKeyPairSync("rsa", { modulusLength: keyBytes * 8 });
      fs.writeFileSync(
        files.decryptionKey,
        rsa.privateKey.export({ format: "pem", type: "pkcs8", cipher: "aes-256-cbc", passphrase: decryptionPass }),
        { mode: 0o600 }
      );

      // The instance: the temporary group (the first normal active), the guest value, the module if needed.
      const client = createChurchToolsClient(env.root, env.apiToken, 30_000);
      const servicePersonId = Number(((await client.get("/whoami")) as any)?.id);
      if (!Number.isSafeInteger(servicePersonId) || servicePersonId <= 0) throw new Error("GET /whoami with the service token gave no person id");
      const admin = new CtSession(env.root, env.admin.token);
      if ((await admin.whoamiId()) !== env.admin.id) throw new Error(`contract: the admin token is not person ${env.admin.id}`);
      try {
        groupId = (await prepareInstance(admin, cleanup, { activePersonId: env.normal.id, waitingPersonId: env.second.id, servicePersonId })).groupId;
      } catch (e) {
        if (e instanceof InstancePrerequisiteError) throw new ContractSetupError(e.missing);
        throw e;
      }

      // The backend sandbox with this run's machine client, and the first normal's entry (written and deleted here).
      sandbox = await startSandbox({
        sandboxDir: env.sandboxDir,
        apiUrl: env.apiUrl,
        apiToken: env.apiToken,
        machineClients: [{ id: MACHINE_CLIENT_ID, key: machineKey, permissions: ["entries:read"] }],
        settings: { categoryId: settingsCategoryId, requirePasswordForPasswordChange: false }
      });
      const box = sandbox;
      cleanup.add("backend sandbox stopped, its folder deleted", () => box.stop());
      const probe = async () =>
        probeEntry(routedFetch(backendUrl, box.url, realFetch), backendUrl, await createMachineToken(machineKey, MACHINE_CLIENT_ID, backendUrl), env.normal.id);
      // Never touch an entry this run did not write (backend.live.test.ts deleted its own already).
      const before = await probe();
      if (before.slug !== "entry-not-found") {
        throw new Error(`the first normal must have no backend entry before the timing run; the probe answered ${before.status} ${before.slug ?? ""}`);
      }
      cleanup.add("entry of the first of the normals deleted", async () => {
        const d = await entryCall("DELETE", box);
        await d.arrayBuffer();
        if (d.status !== 204 && d.status !== 404) throw new Error(`DELETE answered ${d.status}`);
        const after = await probe();
        if (after.slug !== "entry-not-found") throw new Error(`the entry still answers ${after.status} ${after.slug ?? ""}`);
      });
      const put = await entryCall("PUT", box);
      // a generated password comes back once (200); it is not read, kept or printed
      await put.arrayBuffer();
      if (put.status !== 200 && put.status !== 204) throw new Error(`writing the first normal's entry answered ${put.status}`);

      // ct-radius' config as setup/config.json has it, with the temporary group as the only group.
      const config = {
        allowRequestedVlan: true,
        vlanSeparator: "#",
        modules: ["ct-groups", "ct-guests"],
        "ct-groups": {
          wifiAccessGroups: [groupId],
          includeAssignmentGroupsInAccessGroups: true,
          pathToCacheFile: path.join(dir, "groups-cache.sqlite"),
          credentials: {
            usernameFieldName: "cmsUserId",
            pathToPrivateDecryptionKey: files.decryptionKey,
            backendUrl,
            machineClientId: MACHINE_CLIENT_ID,
            pathToMachineClientKey: machineKeyFile
          },
          vlanMapping: { defaultVlan: 30 }
        },
        "ct-guests": { cachePath: path.join(dir, "guest-cache.sqlite"), vlansRequired: false, allowedVlans: [30, 40, 50] }
      };
      fs.writeFileSync(files.config, JSON.stringify(config, null, 2), { mode: 0o600 });
      fs.writeFileSync(
        files.envFile,
        [
          `CT_SERVER_URL=${env.root}`,
          `CT_API_TOKEN=${env.apiToken}`,
          `CT_GROUPS_PRIVATE_DECRYPTION_KEY_PWD=${decryptionPass}`,
          `CT_GROUPS_MACHINE_CLIENT_KEY_PWD=${machinePass}`
        ].join("\n") + "\n",
        { mode: 0o600 }
      );
    })
  );

  afterAll(async () => {
    if (lines.length > 0) console.info(redact(`[contract timings] (backend: ct-pass-store's LOCAL sandbox, not the deployed backend)\n  ${lines.join("\n  ")}`, knownSecrets()));
    const failures = await cleanup.run();
    if (cleanup.done.length > 0) console.info(`[contract cleanup] ${cleanup.done.join("; ")}`);
    if (failures.length > 0) {
      console.error(`[contract cleanup] WARNING, check the instance by hand: ${failures.join("; ")}`);
      throw new Error(`Cleanup failed: ${failures.join("; ")}`);
    }
  });

  it("full refresh (node dist/index.js refresh), twice", () =>
    guarded(async () => {
      if (!files) throw new Error("set-up failed");
      for (const label of ["first", "second"]) {
        fs.rmSync(files.refreshLog, { force: true });
        const run = await runCli(["refresh", "--config", files.config, "--env", files.envFile, "--log", files.refreshLog]);
        const log = logLines(files.refreshLog);
        const done = (m: string) => log.find((l) => l.msg === `Refresh of module ${m} succeeded.`)?.time;
        const groupsAt = done("ct-groups");
        const guestsAt = done("ct-guests");
        expect(run.code, `refresh exit code (log: ${log.map((l) => l.msg).join(" | ")})`).toBe(0);
        expect(groupsAt).toBeTypeOf("number");
        expect(guestsAt).toBeTypeOf("number");
        const ct = run.requests.filter((r) => r.kind === "ct");
        const groupsReqs = ct.filter((r) => r.t <= groupsAt!);
        const guestsReqs = ct.filter((r) => r.t > groupsAt!);
        const firstCt = ct[0]?.t ?? NaN;
        lines.push(
          `refresh (${label}): ${ms(run.ms)} wall, exit ${run.code}; CT requests ${ct.length}, backend ${count(run.requests, "backend")}`,
          `  node start to preload ${ms(run.loadedAt - run.startedAt)}, to first CT request ${ms(firstCt - run.startedAt)}`,
          `  ct-groups: ${ms(groupsAt! - firstCt)} from its first request to its success line; ${groupsReqs.length} requests: ${requestSummary(groupsReqs)}`,
          `    GET /persons pages, start to response headers: ${groupsReqs.filter((r) => r.path.endsWith("/persons")).map((r) => ms(r.ms ?? NaN)).join(", ")}`,
          `  ct-guests: ${ms(guestsAt! - groupsAt!)} after ct-groups; ${guestsReqs.length} requests: ${requestSummary(guestsReqs)}`,
          `  exit after the last success line: ${ms(run.startedAt + run.ms - guestsAt!)}`
        );
        expect(run.ms).toBeLessThan(120_000);
        // the job never calls the backend
        expect(count(run.requests, "backend")).toBe(0);
      }
    }));

  it("baselines: node alone, node with all of ct-radius' imports (refresh --help)", () =>
    guarded(async () => {
      if (!files) throw new Error("set-up failed");
      const bare: Run[] = [];
      for (let i = 0; i < RUNS; i++) bare.push(await runNode(["-e", "0"]));
      const imports: Run[] = [];
      for (let i = 0; i < RUNS; i++) imports.push(await runCli(["refresh", "--help"]));
      lines.push(
        `baseline node -e 0: ${stats(bare.map((r) => r.ms))}`,
        `baseline node --import preload dist/index.js refresh --help (every import, no work): ${stats(imports.map((r) => r.ms))}`
      );
      for (const r of imports) expect(r.code).toBe(0);
    }));

  it(`logins on an answer-cache miss (${RUNS} runs each): member, guest, unknown name`, () =>
    guarded(async () => {
      if (!files) throw new Error("set-up failed");
      const member: Run[] = [];
      for (let i = 0; i < RUNS; i++) member.push(await login(env.normal.username));
      const decryptFailures = logLines(files.loginLog).filter((l) => l.msg.includes("Decryption failed")).length;
      describeRuns("member, snapshot fresh (backend fetch + key import + decrypt, which fails by design: Reject)", member);
      lines.push(`  log: ${decryptFailures} of ${RUNS} logins reached the decryption`);

      const guest: Run[] = [];
      for (let i = 0; i < RUNS; i++) guest.push(await login(TEMP_NAME));
      // The temporary guest's name has no guest prefix (the instance's prefix is kept or set to ""), so its first login
      // reloads ct-groups as an unknown name would; a prefixed name skips that (CtGroupsModule.authorize.test.ts).
      describeRuns("guest, the run's temporary guest (no guest prefix: the first run reloads ct-groups)", guest);

      const unknown = `ct-radius-timing-${crypto.randomBytes(6).toString("hex")}`;
      const missing: Run[] = [];
      for (let i = 0; i < RUNS; i++) missing.push(await login(unknown));
      describeRuns("unknown name (first: refresh on the miss, then marked unknown)", missing);

      // Sanity only: the expected answers, the member's path through the backend, FreeRADIUS' 10 s limit.
      expect(member.map((r) => r.answer)).toEqual(member.map(() => "reject"));
      expect(decryptFailures).toBe(RUNS);
      for (const r of member) expect(count(r.requests, "backend")).toBe(1);
      for (const r of member) expect(count(r.requests, "ct")).toBe(0);
      expect(guest.every((r) => r.answer === "challenge" || r.answer === "accept")).toBe(true);
      expect(missing.map((r) => r.answer)).toEqual(missing.map(() => "reject"));
      for (const r of [...member, ...guest, ...missing]) expect(r.ms).toBeLessThan(10_000);
    }));

  it("decryption in-process: key import and a decrypt that succeeds vs. one that fails (same key size)", () =>
    guarded(async () => {
      if (!files) throw new Error("set-up failed");
      const pem = fs.readFileSync(files.decryptionKey);
      const imports: number[] = [];
      let key: crypto.KeyObject | null = null;
      for (let i = 0; i < RUNS; i++) {
        const t = performance.now();
        key = crypto.createPrivateKey({ key: pem, passphrase: files.decryptionPass });
        imports.push(performance.now() - t);
      }
      const pub = crypto.createPublicKey(key!);
      const oaep = { padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" };
      const good = crypto.publicEncrypt({ key: pub, ...oaep }, Buffer.from(crypto.randomBytes(12).toString("hex")));
      const other = crypto.publicEncrypt({ key: crypto.generateKeyPairSync("rsa", { modulusLength: keyBytes * 8 }).publicKey, ...oaep }, Buffer.from("x"));
      const ok: number[] = [];
      const fail: number[] = [];
      for (let i = 0; i < RUNS; i++) {
        let t = performance.now();
        crypto.privateDecrypt({ key: key!, ...oaep }, good);
        ok.push(performance.now() - t);
        t = performance.now();
        expect(() => crypto.privateDecrypt({ key: key!, ...oaep }, other)).toThrow();
        fail.push(performance.now() - t);
      }
      const sub = (v: number[]) => v.map((x) => x.toFixed(2)).join(", ");
      lines.push(
        `decryption key (${keyBytes * 8} bit RSA, encrypted PKCS#8): import ${stats(imports)}`,
        `  decrypt that succeeds: ${sub(ok)} ms; decrypt that fails: ${sub(fail)} ms`
      );
    }));
});

describe.skipIf(ENABLED)("timings (set CT_CONTRACT_TIMING=1 to measure)", () => {
  it.skip("skipped: CT_CONTRACT_TIMING is not 1", () => {});
});
