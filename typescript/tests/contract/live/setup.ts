import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/**
 * What the live contract run needs, checked before any case (docs/testing.md, "The contract run"). `CT_API_URL` and
 * `CT_API_TOKEN` come from `$CT_PASS_STORE_DIR/backend/phpunit.xml` (scripts/contract.sh reads them into this
 * process only), the fixture users from that checkout's gitignored `backend/tests/Contract/fixtures/` (or
 * `CT_FIXTURES_DIR`). The backend sandbox is the pinned commit of ct-pass-store (`ct-pass-store.lock`), exported by
 * contract.sh into `.cache/ct-pass-store-<sha>/`. Without all of it the run aborts naming every missing piece; it is
 * never reported as passed. The entries name what is missing, never a value.
 */

export const CONTRACT_DIR = path.resolve(import.meta.dirname, "..");
export const TYPESCRIPT_DIR = path.resolve(CONTRACT_DIR, "../..");
export const REPO_DIR = path.resolve(TYPESCRIPT_DIR, "..");
export const LOCK_FILE = path.join(CONTRACT_DIR, "ct-pass-store.lock");

export interface FixtureUser {
  id: number;
  username: string;
  pwd: string;
}

export interface ContractEnv {
  /** `https://<instance>/api`, without a trailing slash. */
  apiUrl: string;
  /** `https://<instance>`. */
  root: string;
  host: string;
  apiToken: string;
  admin: FixtureUser;
  /** The first normal fixture user. */
  normal: FixtureUser;
  /** The second normal fixture user, or the admin fixture user when there is only one. */
  second: FixtureUser;
  persons: { active: number; archived: number; deleted: number };
  ctPassStoreDir: string;
  commit: string;
  /** The exported ct-pass-store tree (its `backend/` has the dev packages). */
  sandboxDir: string;
}

export class ContractSetupError extends Error {
  constructor(missing: string[]) {
    super(
      `The contract run needs a ChurchTools test instance, ct-pass-store and local configuration. Missing: ${missing.join("; ")}. ` +
        'See docs/testing.md, section "The contract run".'
    );
    this.name = "ContractSetupError";
  }
}

/** Where the files and tools are; a parameter so the checks can be unit-tested. */
export interface SetupDeps {
  fixturesDir: string;
  /** The exported ct-pass-store tree; `null` commit means the lock is unreadable. */
  sandboxDir: string;
  commit: string | null;
  onPath: (command: string) => boolean;
  /** Whether the pinned commit is in `$CT_PASS_STORE_DIR`. */
  commitExists: () => boolean;
}

/** The pinned commit of `ct-pass-store.lock` (`commit = <40 hex>`), or null. */
export function readLock(file: string = LOCK_FILE): string | null {
  try {
    for (const line of fs.readFileSync(file, "utf8").split("\n")) {
      const m = line.match(/^\s*commit\s*=\s*([0-9a-f]{40})\s*$/);
      if (m) return m[1]!;
    }
  } catch {
    // reported by the caller
  }
  return null;
}

export function ctPassStoreDir(env: NodeJS.ProcessEnv = process.env): string {
  return path.resolve(REPO_DIR, env.CT_PASS_STORE_DIR || "../ct-pass-store");
}

export function sandboxDirFor(commit: string | null): string {
  return path.join(CONTRACT_DIR, ".cache", `ct-pass-store-${commit ?? "unknown"}`);
}

export const defaultDeps = (env: NodeJS.ProcessEnv = process.env): SetupDeps => {
  const dir = ctPassStoreDir(env);
  const commit = readLock();
  return {
    fixturesDir: env.CT_FIXTURES_DIR || path.join(dir, "backend/tests/Contract/fixtures"),
    sandboxDir: sandboxDirFor(commit),
    commit,
    onPath: (command) => spawnSync("sh", ["-c", 'command -v "$1" >/dev/null', "sh", command], { stdio: "ignore" }).status === 0,
    commitExists: () =>
      commit !== null &&
      spawnSync("git", ["-C", dir, "cat-file", "-e", `${commit}^{commit}`], { stdio: "ignore", env: { PATH: process.env.PATH ?? "" } }).status === 0
  };
};

const FIXTURES = ["admin_users.json", "normal_users.json", "person_status.json"] as const;

const positiveId = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v > 0;

function readJson(file: string): unknown {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function usersOf(file: string): FixtureUser[] | null {
  try {
    const list = readJson(file);
    if (!Array.isArray(list)) return null;
    const users = list.filter(
      (u): u is FixtureUser =>
        u && positiveId(u.id) && typeof u.username === "string" && u.username !== "" && typeof u.pwd === "string" && u.pwd !== ""
    );
    // the first entry must be usable; later broken ones are just not used
    return users.length > 0 && users[0] === list[0] ? users : null;
  } catch {
    return null;
  }
}

function personIds(file: string): ContractEnv["persons"] | null {
  try {
    const s = readJson(file) as Record<string, unknown>;
    if (positiveId(s.active) && positiveId(s.archived) && positiveId(s.deleted)) return { active: s.active, archived: s.archived, deleted: s.deleted };
  } catch {
    // reported by the caller
  }
  return null;
}

const apiUrlOk = (raw: string): boolean => {
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && u.username === "" && u.password === "" && /^\/api\/?$/.test(u.pathname) && u.search === "" && u.hash === "";
  } catch {
    return false;
  }
};

const SANDBOX_SOURCES = ["backend/tests/Sandbox/router.php", "backend/tests/Sandbox/SandboxChurchTools.php"];

function supportsMachineClients(sandboxDir: string): boolean {
  return SANDBOX_SOURCES.some((f) => {
    try {
      return fs.readFileSync(path.join(sandboxDir, f), "utf8").includes("CPS_SANDBOX_MACHINE_CLIENTS");
    } catch {
      return false;
    }
  });
}

/** Every missing variable, file, fixture content, tool and sandbox piece, in one list (empty when all is there). */
export function missingPrerequisites(env: NodeJS.ProcessEnv = process.env, deps: SetupDeps = defaultDeps(env)): string[] {
  const missing: string[] = [];
  for (const name of ["CT_API_URL", "CT_API_TOKEN"]) {
    if (!env[name]) missing.push(`environment variable ${name} (the value from $CT_PASS_STORE_DIR/backend/phpunit.xml; npm run test:contract reads it)`);
  }
  if (env.CT_API_URL && !apiUrlOk(env.CT_API_URL)) missing.push("CT_API_URL as https://<instance>/api");

  for (const f of FIXTURES) {
    const file = path.join(deps.fixturesDir, f);
    const label = `fixtures folder/${f}`;
    if (!fs.existsSync(file)) missing.push(`fixture ${label} ($CT_PASS_STORE_DIR/backend/tests/Contract/fixtures or CT_FIXTURES_DIR)`);
    else if (f === "person_status.json" ? personIds(file) === null : usersOf(file) === null) {
      missing.push(f === "person_status.json" ? `positive integer active, archived and deleted ids in ${label}` : `a first user with integer id, username and pwd in ${label}`);
    }
  }

  for (const command of ["php", "composer", "git", "tar"]) {
    if (!deps.onPath(command)) missing.push(`the ${command} command on PATH`);
  }

  if (deps.commit === null) {
    missing.push("a commit = <40 hex sha> line in typescript/tests/contract/ct-pass-store.lock");
    return missing;
  }
  if (!deps.commitExists()) {
    missing.push(`the pinned commit ${deps.commit.slice(0, 12)} in $CT_PASS_STORE_DIR (update the lock or fetch ct-pass-store)`);
  }
  if (!fs.existsSync(path.join(deps.sandboxDir, "backend/vendor/autoload.php"))) {
    missing.push(`the sandbox's backend/vendor in tests/contract/.cache/ct-pass-store-${deps.commit.slice(0, 12)}… (npm run test:contract exports it and runs composer install)`);
  }
  if (!supportsMachineClients(deps.sandboxDir)) {
    missing.push("a ct-pass-store sandbox that supports CPS_SANDBOX_MACHINE_CLIENTS (backend/tests/Sandbox at the pinned commit)");
  }
  return missing;
}

/** The configuration, or one `ContractSetupError` naming everything that is missing. */
export function loadContractEnv(env: NodeJS.ProcessEnv = process.env, deps: SetupDeps = defaultDeps(env)): ContractEnv {
  const missing = missingPrerequisites(env, deps);
  if (missing.length > 0) throw new ContractSetupError(missing);
  const apiUrl = env.CT_API_URL!.replace(/\/+$/, "");
  const url = new URL(apiUrl);
  const admin = usersOf(path.join(deps.fixturesDir, "admin_users.json"))![0]!;
  const normals = usersOf(path.join(deps.fixturesDir, "normal_users.json"))!;
  return {
    apiUrl,
    root: url.origin,
    host: url.host,
    apiToken: env.CT_API_TOKEN!,
    admin,
    normal: normals[0]!,
    second: normals[1] ?? admin,
    persons: personIds(path.join(deps.fixturesDir, "person_status.json"))!,
    ctPassStoreDir: ctPassStoreDir(env),
    commit: deps.commit!,
    sandboxDir: deps.sandboxDir
  };
}

/** The values every redaction of this run hides: token, host and the fixture users' names. */
export function secretsOf(env: ContractEnv): string[] {
  return [env.apiToken, env.host, env.apiUrl, env.root, env.admin.username, env.normal.username, env.second.username];
}

/** How the sandbox answered `GET /v1/entries/{id}` for one probe person. */
export interface EntryProbe {
  status: number;
  slug?: string;
}

/**
 * What the backend probe says about the persons the backend cases use: the first normal fixture user must have no
 * entry yet (the run writes one and deletes it; it never touches a real entry), `persons.active` must exist without
 * an entry, `persons.deleted` must be unknown to the backend.
 */
export function entryPrerequisites(p: { normal: EntryProbe; withoutEntry: EntryProbe; unknown: EntryProbe }): string[] {
  const missing: string[] = [];
  const said = (a: EntryProbe) => `${a.status}${a.slug ? ` ${a.slug}` : ""}`;
  if (p.normal.status === 200) {
    missing.push(
      "the first normal fixture user already has a backend entry; the run doesn't touch real entries (if a crashed contract run left it, delete it as docs/testing.md says)"
    );
  } else if (p.normal.slug !== "entry-not-found") {
    missing.push(`the backend probe of the first normal fixture user answered ${said(p.normal)}, expected 404 entry-not-found`);
  }
  if (p.withoutEntry.slug !== "entry-not-found") {
    missing.push(`person_status.json's active person must exist without a backend entry; the probe answered ${said(p.withoutEntry)}`);
  }
  if (p.unknown.slug !== "person-not-found") {
    missing.push(`person_status.json's deleted person must be unknown to the backend; the probe answered ${said(p.unknown)}`);
  }
  return missing;
}

// ---------------------------------------------------------------------------------------------------------------
// Vitest global setup: the run aborts before the first case when anything is missing.

/** What the global setup measured on the instance, handed to the test files (`inject`). */
export interface InstanceFacts {
  /** ct-pass-store's `backendUrl` setting: the `aud` of machine tokens; requests to it are routed to the sandbox. */
  backendUrl: string;
  /** The id of ct-pass-store's `settings` category (the sandbox overrides one key of it in what the backend reads). */
  settingsCategoryId: number;
  /** The size of the instance's RSA encryption key in bytes (a ciphertext has exactly this length). */
  keyBytes: number;
}

declare module "vitest" {
  export interface ProvidedContext {
    instance: InstanceFacts;
  }
}

/** A ChurchTools client with the service token for the global setup. */
async function setupClient(env: ContractEnv) {
  const { createChurchToolsClient } = await import("../../../src/core/churchtoolsSetup.js");
  return createChurchToolsClient(env.root, env.apiToken, 30_000);
}

/** ct-pass-store's settings and encryption key on the instance, read with the service token (never written). */
async function readInstanceFacts(env: ContractEnv): Promise<{ facts: InstanceFacts | null; missing: string[] }> {
  const crypto = await import("node:crypto");
  const client = await setupClient(env);
  const missing: string[] = [];
  const mod: any = await client.get("/custommodules/ctpassstore");
  const categories: any[] = await client.get(`/custommodules/${mod.id}/customdatacategories`);
  const newest = async (name: string): Promise<{ categoryId: number; value: Record<string, unknown> } | null> => {
    const c = categories.find((x) => x.name === name);
    if (!c) return null;
    const values: any[] = await client.get(`/custommodules/${mod.id}/customdatacategories/${c.id}/customdatavalues`);
    const v = values.reduce((a: any, b: any) => (a === undefined || b.id > a.id ? b : a), undefined);
    try {
      return { categoryId: c.id, value: v ? JSON.parse(v.value) : {} };
    } catch {
      return { categoryId: c.id, value: {} };
    }
  };
  const settings = await newest("settings");
  const encryption = await newest("encryptionSettings");
  const backendUrl = settings?.value.backendUrl;
  let url: URL | null = null;
  try {
    url = typeof backendUrl === "string" ? new URL(backendUrl) : null;
  } catch {
    url = null;
  }
  if (!settings || !url || url.protocol !== "https:" || url.search !== "" || url.hash !== "" || url.username !== "") {
    missing.push("an https backendUrl in ct-pass-store's settings value on the instance (the run reads it, never writes it)");
  }
  let keyBytes = 0;
  try {
    const bits = crypto.createPublicKey(String(encryption?.value.publicKey)).asymmetricKeyDetails?.modulusLength;
    keyBytes = typeof bits === "number" ? bits / 8 : 0;
  } catch {
    keyBytes = 0;
  }
  if (keyBytes === 0) missing.push("an RSA publicKey in ct-pass-store's encryptionSettings value on the instance");
  if (missing.length > 0 || !settings || typeof backendUrl !== "string") return { facts: null, missing };
  return { facts: { backendUrl: backendUrl.replace(/\/+$/, ""), settingsCategoryId: settings.categoryId, keyBytes }, missing };
}

/**
 * The service user (`CT_API_TOKEN`) stands in for ct-radius' own service user, so it needs what that one needs:
 * `view` on the ct-radius extension and its guests and settings categories (measured 2026-11-16: without it
 * `GET /custommodules/ctradius` answers 401 naming the permission). A missing module is fine: the run creates it.
 */
export async function serviceUserPrerequisites(client: { get(path: string): Promise<any> }): Promise<string[]> {
  const status = (e: any): number | undefined => e?.response?.status ?? e?.status;
  const right =
    'the service user (CT_API_TOKEN) needs the ChurchTools permission "view" of the ct-radius extension (ctradius) and of its guests and settings categories, as ct-radius\' own service user does';
  let mod: any;
  try {
    mod = await client.get("/custommodules/ctradius");
  } catch (e) {
    const s = status(e);
    if (s === 404) return [];
    if (s === 401 || s === 403) return [right];
    throw e;
  }
  const categories: any[] = await client.get(`/custommodules/${mod.id}/customdatacategories`);
  const names = new Set(categories.map((c) => c?.name));
  return names.has("guests") && names.has("settings") ? [] : [right];
}

/** Asks a fresh sandbox about the persons the backend cases use (`entryPrerequisites`). */
async function probeEntries(env: ContractEnv, facts: InstanceFacts): Promise<string[]> {
  const crypto = await import("node:crypto");
  const { startSandbox, routedFetch, probeEntry } = await import("./sandbox.js");
  const { createMachineToken } = await import("../../../src/core/modules/ct-groups/MachineToken.js");
  const key = crypto.generateKeyPairSync("ed25519").privateKey;
  const sandbox = await startSandbox({
    sandboxDir: env.sandboxDir,
    apiUrl: env.apiUrl,
    apiToken: env.apiToken,
    machineClients: [{ id: "ct-radius-contract-probe", key, permissions: ["entries:read"] }]
  });
  try {
    const f = routedFetch(facts.backendUrl, sandbox.url, globalThis.fetch);
    const probe = async (id: number) => probeEntry(f, facts.backendUrl, await createMachineToken(key, "ct-radius-contract-probe", facts.backendUrl), id);
    // sequential: few calls, no burst against ChurchTools' rate limiter
    const normal = await probe(env.normal.id);
    const withoutEntry = await probe(env.persons.active);
    const unknown = await probe(env.persons.deleted);
    return entryPrerequisites({ normal, withoutEntry, unknown });
  } finally {
    await sandbox.stop();
  }
}

export default async function globalSetup(project: { provide: (key: "instance", value: InstanceFacts) => void }): Promise<void> {
  const env = loadContractEnv();
  const { guarded, registerSecrets, guardConsole } = await import("./redact.js");
  registerSecrets(...secretsOf(env));
  guardConsole();
  await guarded(async () => {
    // Everything is checked before the list is thrown, so one run names every missing piece.
    const { facts, missing } = await readInstanceFacts(env);
    missing.push(...(await serviceUserPrerequisites(await setupClient(env))));
    if (facts) {
      registerSecrets(facts.backendUrl, new URL(facts.backendUrl).host);
      missing.push(...(await probeEntries(env, facts)));
    }
    if (!facts || missing.length > 0) throw new ContractSetupError(missing);
    project.provide("instance", facts);
  });
}
