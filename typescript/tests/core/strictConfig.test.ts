import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Config } from "../../src/core/Config";
import { CtGroupsModule } from "../../src/core/modules/ct-groups/CtGroupsModule";
import { CtGuestsModule } from "../../src/core/modules/ct-guests/CtGuestsModule";

// Issue #10: a typo in config.json stops ct-radius with an error naming the unknown key and its path, instead of being
// dropped silently (e.g. "vlanMaping" used to drop every VLAN assignment without a message).

const setupDir = path.resolve(__dirname, "../../../setup");

/** setup/config-reference.jsonc without its comments (no comment marker appears inside a string value there). */
function readReference(): Record<string, any> {
  const text = fs.readFileSync(path.join(setupDir, "config-reference.jsonc"), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
  return JSON.parse(text);
}

function readTemplate(): Record<string, any> {
  return JSON.parse(fs.readFileSync(path.join(setupDir, "config.json"), "utf8"));
}

const logger = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) as any;
const client = {} as any;

let dir: string;
const savedEnv = { ...process.env };

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ct-radius-strict-"));
  process.env.CT_SERVER_URL = "https://example.church.tools";
  process.env.CT_API_TOKEN = "token";
  process.env.CT_GROUPS_PRIVATE_DECRYPTION_KEY_PWD = "pwd";
  process.env.CT_GROUPS_MACHINE_CLIENT_KEY_PWD = "mpwd";
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
  process.env = { ...savedEnv };
});

function loadApp(json: unknown) {
  const file = path.join(dir, "config.json");
  fs.writeFileSync(file, JSON.stringify(json));
  return new Config(file).get();
}

describe("strict config: app level", () => {
  it("rejects an unknown top-level key and names it", () => {
    const cfg = { ...readTemplate(), allowRequestedVLAN: true };
    expect(() => loadApp(cfg)).toThrow(/allowRequestedVLAN: unknown key/);
  });

  it("accepts a block of a registered module that is not listed in modules", () => {
    const cfg = { ...readTemplate(), modules: ["ct-groups"] };
    expect(() => loadApp(cfg)).not.toThrow();
  });

  it("rejects a block named like no registered module", () => {
    const cfg = { ...readTemplate(), "ct-group": {} };
    expect(() => loadApp(cfg)).toThrow(/ct-group: unknown key/);
  });
});

describe("strict config: ct-groups", () => {
  const groups = () => structuredClone(readTemplate()["ct-groups"]);

  it("rejects a typo in the module block (vlanMaping) and names it", () => {
    const { vlanMapping, ...rest } = groups();
    expect(() => new CtGroupsModule(client, { ...rest, vlanMaping: vlanMapping }, logger())).toThrow(/vlanMaping: unknown key/);
  });

  it("rejects a typo in credentials and names its path", () => {
    const cfg = groups();
    cfg.credentials.usernameFeldName = "cmsUserId";
    expect(() => new CtGroupsModule(client, cfg, logger())).toThrow(/credentials\.usernameFeldName: unknown key/);
  });

  it("rejects a typo in vlanMapping and names its path", () => {
    const cfg = groups();
    cfg.vlanMapping.defaultVLAN = 30;
    expect(() => new CtGroupsModule(client, cfg, logger())).toThrow(/vlanMapping\.defaultVLAN: unknown key/);
  });

  it("rejects a typo in an assignment and names its path", () => {
    const cfg = groups();
    cfg.vlanMapping.assignments[0] = { groupId: 71, vlan: 20 };
    expect(() => new CtGroupsModule(client, cfg, logger())).toThrow(/vlanMapping\.assignments\.0\.groupId: unknown key/);
  });

  it("refuses the removed keys cacheTimeout and unknownNameSeconds with a removal hint (#18)", () => {
    const err = (() => { try { new CtGroupsModule(client, { ...groups(), cacheTimeout: 60, unknownNameSeconds: 60 }, logger()); } catch (e) { return String(e); } return ""; })();
    expect(err).toMatch(/- cacheTimeout: removed after v1\.1\.0 \(no longer used\); delete it from config\.json/);
    expect(err).toMatch(/- unknownNameSeconds: removed after v1\.1\.0 \(no longer used\); delete it from config\.json/);
  });
});

describe("strict config: ct-guests", () => {
  const guests = () => structuredClone(readTemplate()["ct-guests"]);

  it("rejects a typo (allowedVlan) and names it", () => {
    const { allowedVlans, ...rest } = guests();
    expect(() => new CtGuestsModule(client, { ...rest, allowedVlan: allowedVlans }, logger())).toThrow(/allowedVlan: unknown key/);
  });

  it("refuses the removed keys cacheTimeout and unknownNameSeconds with a removal hint (#18)", () => {
    const err = (() => { try { new CtGuestsModule(client, { ...guests(), cacheTimeout: 60, unknownNameSeconds: 60 }, logger()); } catch (e) { return String(e); } return ""; })();
    expect(err).toMatch(/- cacheTimeout: removed after v1\.1\.0 \(no longer used\); delete it from config\.json/);
    expect(err).toMatch(/- unknownNameSeconds: removed after v1\.1\.0 \(no longer used\); delete it from config\.json/);
  });
});

describe("strict config: the shipped files stay valid", () => {
  for (const [name, read] of [["setup/config.json", readTemplate], ["setup/config-reference.jsonc", readReference]] as const) {
    it(`${name}: every key is accepted by the app and both module schemas`, () => {
      const cfg = read();
      expect(() => loadApp(cfg)).not.toThrow();
      expect(() => new CtGroupsModule(client, cfg["ct-groups"], logger())).not.toThrow();
      expect(() => new CtGuestsModule(client, cfg["ct-guests"], logger())).not.toThrow();
    });
  }
});
