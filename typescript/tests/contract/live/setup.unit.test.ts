import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ContractConfigError, type ContractConfig } from "../../../../scripts/contract-config.mjs";
import { ContractSetupError, entryPrerequisites, loadContractEnv, missingPrerequisites, readLock, secretsOf, serviceUserPrerequisites, type SetupDeps } from "./setup.js";

// Invented values only: no instance, no token, no fixture person of the real test instance.
const SHA = "0123456789abcdef0123456789abcdef01234567";
let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ct-radius-setup-test-"));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const CONFIG: ContractConfig = {
  apiUrl: "https://ct.example/api",
  root: "https://ct.example",
  host: "ct.example",
  serviceToken: "invented-service-token",
  operator: { id: 11, token: "invented-operator-token", username: "ada" },
  admin: { id: 11, token: "invented-operator-token", username: "ada" },
  normals: [{ id: 12, username: "bob" }],
  persons: { active: 13, archived: 14, deleted: 15 }
};

function completeDeps(config: ContractConfig = CONFIG): SetupDeps {
  const root = fs.mkdtempSync(path.join(dir, "deps-"));
  const sandbox = path.join(root, "cache");
  fs.mkdirSync(path.join(sandbox, "backend/vendor"), { recursive: true });
  fs.mkdirSync(path.join(sandbox, "backend/tests/Sandbox"), { recursive: true });
  fs.writeFileSync(path.join(sandbox, "backend/vendor/autoload.php"), "<?php\n");
  fs.writeFileSync(path.join(sandbox, "backend/tests/Sandbox/router.php"), "<?php\n");
  fs.writeFileSync(path.join(sandbox, "backend/tests/Sandbox/SandboxChurchTools.php"), "<?php // CPS_SANDBOX_MACHINE_CLIENTS\n");
  return {
    loadConfig: () => config,
    sandboxDir: sandbox,
    commit: SHA,
    onPath: () => true,
    commitExists: () => true
  };
}

const ENV = { CT_CONTRACT_CONFIG: "/invented/contract.local.json" };

describe("missingPrerequisites", () => {
  it("is empty when everything is there", () => {
    expect(missingPrerequisites(ENV, completeDeps())).toEqual([]);
    const env = loadContractEnv(ENV, completeDeps());
    expect(env).toMatchObject({
      root: "https://ct.example",
      host: "ct.example",
      apiToken: "invented-service-token",
      normal: { id: 12, username: "bob" },
      admin: { id: 11, token: "invented-operator-token" },
      persons: { active: 13, deleted: 15 }
    });
  });

  it("lists every missing prerequisite at once", () => {
    const deps: SetupDeps = {
      loadConfig: () => {
        throw new Error("not called without CT_CONTRACT_CONFIG");
      },
      sandboxDir: path.join(dir, "no-cache"),
      commit: SHA,
      onPath: () => false,
      commitExists: () => false
    };
    const missing = missingPrerequisites({}, deps);
    const expected = [
      /CT_CONTRACT_CONFIG \(npm run test:contract sets it\)/,
      /\bphp\b/,
      /\bcomposer\b/,
      /\bgit\b/,
      /\btar\b/,
      /pinned commit .*update the lock or fetch ct-pass-store/,
      /vendor/,
      /CPS_SANDBOX_MACHINE_CLIENTS/
    ];
    for (const pattern of expected) expect(missing.some((m) => pattern.test(m)), String(pattern)).toBe(true);
    expect(() => loadContractEnv({}, deps)).toThrow(ContractSetupError);
    try {
      loadContractEnv({}, deps);
    } catch (e) {
      for (const m of missing) expect((e as Error).message).toContain(m);
    }
  });

  it("names a sandbox without machine-client support and an unreadable lock", () => {
    const deps = completeDeps();
    fs.writeFileSync(path.join(deps.sandboxDir, "backend/tests/Sandbox/SandboxChurchTools.php"), "<?php\n");
    expect(missingPrerequisites(ENV, deps)).toEqual([expect.stringMatching(/CPS_SANDBOX_MACHINE_CLIENTS/)]);
    expect(missingPrerequisites(ENV, { ...completeDeps(), commit: null })).toEqual([expect.stringMatching(/ct-pass-store\.lock/)]);
  });

  it("turns config problems into missing items", () => {
    const deps: SetupDeps = {
      ...completeDeps(),
      loadConfig: () => {
        throw new ContractConfigError(["operator.token is missing or empty", "persons.deleted must be a positive integer"]);
      }
    };
    expect(missingPrerequisites(ENV, deps)).toEqual(["operator.token is missing or empty", "persons.deleted must be a positive integer"]);
  });

  it("passes the CT_CONTRACT_CONFIG path to the reader", () => {
    const seen: string[] = [];
    const deps: SetupDeps = { ...completeDeps(), loadConfig: (file) => (seen.push(file), CONFIG) };
    loadContractEnv(ENV, deps);
    expect(seen.every((f) => f === "/invented/contract.local.json") && seen.length > 0).toBe(true);
  });

  it("second falls back to admin", () => {
    expect(loadContractEnv(ENV, completeDeps()).second).toEqual({ id: 11, token: "invented-operator-token", username: "ada" });
    const two = { ...CONFIG, normals: [...CONFIG.normals, { id: 16, username: "cleo" }] };
    expect(loadContractEnv(ENV, completeDeps(two)).second).toEqual({ id: 16, username: "cleo" });
  });

  it("secretsOf holds both tokens and every username, nothing undefined", () => {
    const config = { ...CONFIG, admin: { id: 17, token: "invented-admin-token" } };
    const secrets = secretsOf(loadContractEnv(ENV, completeDeps(config)));
    for (const s of ["invented-service-token", "invented-admin-token", "ct.example", "https://ct.example/api", "https://ct.example", "bob"]) expect(secrets).toContain(s);
    expect(secrets.every((s) => typeof s === "string" && s !== "")).toBe(true);
  });
});

describe("entryPrerequisites", () => {
  const ok = {
    normal: { status: 404, slug: "entry-not-found" },
    withoutEntry: { status: 404, slug: "entry-not-found" },
    unknown: { status: 404, slug: "person-not-found" }
  };

  it("is empty for the expected answers", () => {
    expect(entryPrerequisites(ok)).toEqual([]);
  });

  it("reports an existing entry of the first normal", () => {
    const missing = entryPrerequisites({ ...ok, normal: { status: 200 } });
    expect(missing).toEqual([expect.stringMatching(/first of the normals \(contract.local.json\) already has a backend entry/)]);
  });

  it("reports unexpected answers for the other probe persons", () => {
    const missing = entryPrerequisites({ normal: { status: 503, slug: "upstream-rate-limited" }, withoutEntry: { status: 200 }, unknown: { status: 404, slug: "entry-not-found" } });
    expect(missing).toHaveLength(3);
    expect(missing[0]).toMatch(/503 upstream-rate-limited/);
  });
});

describe("readLock", () => {
  it("reads the commit and ignores comments", () => {
    const file = path.join(dir, "x.lock");
    fs.writeFileSync(file, `# comment\ncommit = ${SHA}\n`);
    expect(readLock(file)).toBe(SHA);
    fs.writeFileSync(file, "commit = main\n");
    expect(readLock(file)).toBeNull();
    expect(readLock(path.join(dir, "missing.lock"))).toBeNull();
  });
});

describe("serviceUserPrerequisites", () => {
  const refusing = (status: number) => ({ get: async () => Promise.reject(Object.assign(new Error("refused"), { response: { status } })) });
  const answering = (categories: string[]) => ({
    get: async (p: string) => (p === "/custommodules/ctradius" ? { id: 5 } : categories.map((name, i) => ({ id: i + 1, name })))
  });

  it("asks for the view right when ChurchTools refuses the module or hides a category", async () => {
    for (const client of [refusing(401), refusing(403), answering(["guests"])]) {
      expect(await serviceUserPrerequisites(client)).toEqual([expect.stringMatching(/permission "view" of the ct-radius extension/)]);
    }
  });

  it("is satisfied by a visible module with both categories, or by no module (the run creates it)", async () => {
    expect(await serviceUserPrerequisites(answering(["guests", "settings"]))).toEqual([]);
    expect(await serviceUserPrerequisites(refusing(404))).toEqual([]);
    await expect(serviceUserPrerequisites(refusing(500))).rejects.toThrow("refused");
  });
});
