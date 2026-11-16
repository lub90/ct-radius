import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ContractSetupError, entryPrerequisites, loadContractEnv, missingPrerequisites, readLock, serviceUserPrerequisites, type SetupDeps } from "./setup.js";

// Invented values only: no instance, no token, no fixture person of the real test instance.
const SHA = "0123456789abcdef0123456789abcdef01234567";
let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ct-radius-setup-test-"));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function completeDeps(): SetupDeps {
  const root = fs.mkdtempSync(path.join(dir, "deps-"));
  const fixtures = path.join(root, "fixtures");
  fs.mkdirSync(fixtures);
  fs.writeFileSync(path.join(fixtures, "admin_users.json"), JSON.stringify([{ id: 11, username: "ada", pwd: "x1" }]));
  fs.writeFileSync(path.join(fixtures, "normal_users.json"), JSON.stringify([{ id: 12, username: "bob", pwd: "x2" }]));
  fs.writeFileSync(path.join(fixtures, "person_status.json"), JSON.stringify({ active: 13, archived: 14, deleted: 15 }));
  const sandbox = path.join(root, "cache");
  fs.mkdirSync(path.join(sandbox, "backend/vendor"), { recursive: true });
  fs.mkdirSync(path.join(sandbox, "backend/tests/Sandbox"), { recursive: true });
  fs.writeFileSync(path.join(sandbox, "backend/vendor/autoload.php"), "<?php\n");
  fs.writeFileSync(path.join(sandbox, "backend/tests/Sandbox/router.php"), "<?php\n");
  fs.writeFileSync(path.join(sandbox, "backend/tests/Sandbox/SandboxChurchTools.php"), "<?php // CPS_SANDBOX_MACHINE_CLIENTS\n");
  return {
    fixturesDir: fixtures,
    sandboxDir: sandbox,
    commit: SHA,
    onPath: () => true,
    commitExists: () => true
  };
}

const ENV = { CT_API_URL: "https://ct.example/api", CT_API_TOKEN: "invented-token" };

describe("missingPrerequisites", () => {
  it("is empty when everything is there", () => {
    expect(missingPrerequisites(ENV, completeDeps())).toEqual([]);
    const env = loadContractEnv(ENV, completeDeps());
    expect(env).toMatchObject({ root: "https://ct.example", host: "ct.example", normal: { id: 12 }, admin: { id: 11 }, persons: { active: 13, deleted: 15 } });
  });

  it("lists every missing prerequisite at once", () => {
    const deps: SetupDeps = {
      fixturesDir: path.join(dir, "no-fixtures"),
      sandboxDir: path.join(dir, "no-cache"),
      commit: SHA,
      onPath: () => false,
      commitExists: () => false
    };
    const missing = missingPrerequisites({}, deps);
    const expected = [
      /CT_API_URL/,
      /CT_API_TOKEN/,
      /admin_users\.json/,
      /normal_users\.json/,
      /person_status\.json/,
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

  it("rejects a non-https CT_API_URL", () => {
    for (const url of ["http://ct.example/api", "https://ct.example/", "https://user:pw@ct.example/api", "not a url"]) {
      const missing = missingPrerequisites({ ...ENV, CT_API_URL: url }, completeDeps());
      expect(missing).toEqual(["CT_API_URL as https://<instance>/api"]);
    }
  });

  it("names a fixture file without a usable first user", () => {
    const deps = completeDeps();
    fs.writeFileSync(path.join(deps.fixturesDir, "normal_users.json"), JSON.stringify([{ id: "12", username: "bob" }]));
    expect(missingPrerequisites(ENV, deps)).toEqual([expect.stringMatching(/first user .*normal_users\.json/)]);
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

  it("reports an existing entry of the fixture user", () => {
    const missing = entryPrerequisites({ ...ok, normal: { status: 200 } });
    expect(missing).toEqual([expect.stringMatching(/first normal fixture user already has a backend entry/)]);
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
