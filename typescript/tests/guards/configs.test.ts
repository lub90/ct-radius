// Guards: no secret in a committed config or compose file, and the startup refusals stay in place.
// Secret names are collected from the sources that read them (the Zod schemas and the env reads), not listed by hand.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import dotenv from "dotenv";
import { loadMachineKey } from "../../src/core/modules/ct-groups/MachineToken.ts";
import { CtPasswordService } from "../../src/core/modules/ct-groups/CtPasswordService.ts";
import { CtGuestsConfigSchema } from "../../src/core/modules/ct-guests/CtGuestsConfigSchema.ts";
import { CtGroupsModule } from "../../src/core/modules/ct-groups/CtGroupsModule.ts";

const tsDir = path.resolve(__dirname, "..", "..");
const setupDir = path.resolve(tsDir, "..", "setup");
const keysDir = path.resolve(__dirname, "..", "core", "modules", "ct-groups", "fixtures", "keys");
const read = (p: string) => fs.readFileSync(p, "utf8");

// Rule for a secret name: contains token/password/pwd/passphrase/secret, or is an api/secret/access/auth key
// (apiKey, CT_API_KEY). Not every word with "key": pathToPrivateDecryptionKey and pathToMachineClientKey are paths.
const SECRET_WORD = /(token|password|pwd|passphrase|secret|(api|secret|access|auth)[-_]?key)/i;

function listSourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e =>
    e.isDirectory() ? listSourceFiles(path.join(dir, e.name)) : e.name.endsWith(".ts") ? [path.join(dir, e.name)] : []);
}

/** Config keys the schemas declare as secrets (e.g. apiToken, privateDecryptionKeyPassword) and the env names that carry them, from all of src/. */
function collectSecretNames(srcDir: string = path.join(tsDir, "src")): { keys: Set<string>; envNames: Set<string>; files: string[] } {
  const files = listSourceFiles(srcDir);
  const keys = new Set<string>();
  const envNames = new Set<string>();
  for (const file of files) {
    const src = read(file);
    for (const m of src.matchAll(/^\s*([A-Za-z][A-Za-z0-9]*)\s*:\s*z\./gm)) {
      if (SECRET_WORD.test(m[1])) keys.add(m[1]);
    }
    for (const m of src.matchAll(/process\.env(?:\.([A-Z][A-Z0-9_]*)|\[\s*["']([A-Z][A-Z0-9_]*)["']\s*\])/g)) {
      const name = m[1] ?? m[2];
      if (SECRET_WORD.test(name)) envNames.add(name);
    }
  }
  return { keys, envNames, files };
}

/** JSON with // and /* comments (strings respected) and trailing commas. */
function parseJsonc(text: string): unknown {
  let out = "";
  let inStr = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      out += c;
      if (c === "\\") out += text[++i];
      else if (c === '"') inStr = false;
    } else if (c === '"') {
      inStr = true;
      out += c;
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (c === "/" && text[i + 1] === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i++;
    } else out += c;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
}

function walk(node: unknown, visit: (key: string | null, value: unknown) => void, key: string | null = null): void {
  visit(key, node);
  if (Array.isArray(node)) node.forEach(v => walk(v, visit, key));
  else if (node && typeof node === "object") for (const [k, v] of Object.entries(node)) walk(v, visit, k);
}

// gitleaks-like shapes of real secrets
const SECRET_VALUE_PATTERNS: [string, RegExp][] = [
  ["private key block", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ["AWS access key id", /\b(AKIA|ASIA)[0-9A-Z]{16}\b/],
  ["GitHub token", /\bgh[pousr]_[A-Za-z0-9]{30,}\b/],
  ["Slack token", /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
  ["JWT", /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]*/],
  ["long random string", /\b(?=[A-Za-z0-9+/_-]*\d)(?=[A-Za-z0-9+/_-]*[a-z])(?=[A-Za-z0-9+/_-]*[A-Z])[A-Za-z0-9+/_-]{32,}\b/],
  ["credentials in URL", /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@]+@/i],
];

describe("secret-name collection", () => {
  it("finds the secrets the schemas and the env reads declare", () => {
    const { keys, envNames, files } = collectSecretNames();
    for (const f of ["core/Config.ts", "core/AppConfigSchema.ts", "core/modules/ct-groups/CtGroupsConfigSchema.ts",
      "core/modules/ct-guests/CtGuestsConfigSchema.ts", "core/modules/ct-groups/CtGroupsModule.ts"]) {
      expect(files.map(x => path.relative(path.join(tsDir, "src"), x)), `source scan misses ${f}`).toContain(f);
    }
    expect([...keys]).toEqual(expect.arrayContaining(["apiToken", "privateDecryptionKeyPassword", "machineClientKeyPassword"]));
    expect([...envNames]).toEqual(expect.arrayContaining([
      "CT_API_TOKEN", "CT_GROUPS_PRIVATE_DECRYPTION_KEY_PWD", "CT_GROUPS_MACHINE_CLIENT_KEY_PWD",
    ]));
  });
});

describe("secret-name collection in a new source file", () => {
  it("picks up schema keys and env reads (dot and bracket form) from any file below the scanned directory", () => {
    const dir = fs.mkdtempSync(path.join(process.env.TMPDIR ?? "/tmp", "guard-src-"));
    try {
      fs.mkdirSync(path.join(dir, "deep"));
      fs.writeFileSync(path.join(dir, "deep", "NewSchema.ts"),
        'export const S = z.object({\n  clientSecret: z.string(),\n  apiKey: z.string(),\n  pathToKey: z.string(),\n});\n' +
        'const a = process.env.CT_NEW_PWD;\nconst b = process.env["CT_NEW_API_KEY"];\nconst c = process.env.CT_SOME_URL;\n');
      const { keys, envNames } = collectSecretNames(dir);
      expect([...keys].sort()).toEqual(["apiKey", "clientSecret"]);
      expect([...envNames].sort()).toEqual(["CT_NEW_API_KEY", "CT_NEW_PWD"]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("committed config files", () => {
  it("setup/config.json and setup/config-reference.jsonc have no key that is a secret and no secret-looking value", () => {
    const { keys, envNames } = collectSecretNames();
    const names = new Set([...keys, ...envNames].map(n => n.toLowerCase()));
    for (const file of ["config.json", "config-reference.jsonc"]) {
      const parsed = parseJsonc(read(path.join(setupDir, file)));
      walk(parsed, (key, value) => {
        if (key !== null) {
          expect(names.has(key.toLowerCase()) || SECRET_WORD.test(key), `${file}: key "${key}" is a secret name`).toBe(false);
        }
        if (typeof value === "string") {
          for (const [what, re] of SECRET_VALUE_PATTERNS) {
            expect(re.test(value), `${file}: key "${key}" has a value that looks like a ${what}`).toBe(false);
          }
        }
      });
    }
  });

  it.each(["config.json", "config-reference.jsonc"])("setup/%s requires a guest VLAN and keeps guests out of the members' VLANs", (file) => {
    const config = parseJsonc(read(path.join(setupDir, file))) as Record<string, any>;
    const guests = CtGuestsConfigSchema.parse(config["ct-guests"]);
    expect(guests.vlansRequired).toBe(true);
    const mapping = config["ct-groups"].vlanMapping;
    const members = [mapping.defaultVlan, ...[...mapping.assignments, ...mapping.assignmentsIfRequested].map((a: { vlan: number }) => a.vlan)];
    expect(members.length).toBeGreaterThan(1);
    expect(guests.allowedVlans.filter((v) => members.includes(v))).toEqual([]);
  });

  it("setup/config.json asks ct-groups before ct-guests: a member's name always means the member", () => {
    const { modules } = JSON.parse(read(path.join(setupDir, "config.json"))) as { modules: string[] };
    expect(modules).toEqual(["ct-groups", "ct-guests"]);
  });

  it("the example in docs/ct-guests.md has the same guest VLAN rules", () => {
    const doc = read(path.join(setupDir, "..", "docs", "ct-guests.md"));
    const block = [...doc.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => m[1]!).find((b) => b.includes('"ct-guests"'))!;
    const example = CtGuestsConfigSchema.parse((parseJsonc(block.replace(/^\s*\.\.\.$/m, "")) as any)["ct-guests"]);
    const reference = CtGuestsConfigSchema.parse((parseJsonc(read(path.join(setupDir, "config-reference.jsonc"))) as any)["ct-guests"]);
    expect(example.vlansRequired).toBe(true);
    expect(example.allowedVlans).toEqual(reference.allowedVlans);
  });

  it("setup/env.example holds only placeholders", () => {
    const placeholders: Record<string, string> = {
      CT_RADIUS_PRIVATE_SERVER_KEY_PWD: "KEY_TO_YOUR_SERVER.PEM_FILE",
      CT_API_TOKEN: "secure-api-token-example-for-your-churchtools-ct-radius-user",
      CT_GROUPS_PRIVATE_DECRYPTION_KEY_PWD: "password-for-your-private-decryption-key-from-ct-pass-store-extension",
      CT_GROUPS_MACHINE_CLIENT_KEY_PWD: "password-for-your-machine-client-key-created-by-keygen",
    };
    const parsed = dotenv.parse(read(path.join(setupDir, "env.example")));
    expect(Object.keys(parsed).length).toBeGreaterThan(0);
    // the server URL placeholder is pinned by hash (the pre-commit check flags the host as a literal)
    const serverUrlSha256 = "57f35520c68db3329eb6b85cae0642a38b25dea1f48cb1e1eab8ca1f23caba38";
    const { CT_SERVER_URL, ...rest } = parsed;
    expect(createHash("sha256").update(CT_SERVER_URL ?? "").digest("hex"), "env.example: CT_SERVER_URL is not the placeholder").toBe(serverUrlSha256);
    for (const [name, value] of Object.entries(rest)) {
      expect(name in placeholders, `env.example: ${name} is not a known placeholder entry`).toBe(true);
      expect(value, `env.example: ${name} is not the placeholder`).toBe(placeholders[name]);
    }
    // every secret the code reads is still only a placeholder here
    for (const name of collectSecretNames().envNames) {
      if (name in parsed) expect(parsed[name]).toBe(placeholders[name]);
    }
  });

  it("setup/docker-compose.yml limits the memory and the processes of ct-radius-server", () => {
    const service = read(path.join(setupDir, "docker-compose.yml")).split(/^ {2}(?=\S)/m).find((s) => s.startsWith("ct-radius-server:"))!;
    expect(service).toMatch(/^ {4}mem_limit: 1g$/m);
    expect(service).toMatch(/^ {4}pids_limit: 300$/m);
  });

  it("setup/docker-compose.yml has no inline secret", () => {
    const { envNames } = collectSecretNames();
    const lines = read(path.join(setupDir, "docker-compose.yml")).split("\n");
    // the secrets come only through env_file, or as `NAME: ${NAME}` from the folder's .env
    expect(lines.some(l => /^\s*env_file:/.test(l))).toBe(true);
    let envIndent = -1;
    lines.forEach((line, i) => {
      const where = `docker-compose.yml:${i + 1}`;
      const code = line.replace(/\s#.*$/, "");
      const indent = code.search(/\S/);
      if (indent === -1) return;
      if (/^\s*environment:/.test(code)) {
        envIndent = indent;
        // inline form `environment: { A: b }` / `environment: [A=b]`
        expect(/^\s*environment:\s*\S/.test(code) && SECRET_WORD.test(code), `${where}: inline environment with a secret`).toBe(false);
        return;
      }
      if (envIndent >= 0 && indent <= envIndent) envIndent = -1;
      if (envIndent >= 0) {
        const entry = code.trim().replace(/^-\s*/, "").replace(/^["']|["']$/g, "");
        const name = entry.split(/[=:]/)[0].trim();
        const value = entry.slice(name.length).replace(/^\s*[=:]\s*/, "").trim();
        // allowed: no value, or the same variable interpolated from the folder's .env (`NAME: ${NAME}`, or
        // `NAME: ${NAME:?message}`, which stops compose when it is missing; the message is plain text, no `$`)
        const inline = value !== "" && !new RegExp(`^\\$\\{${name}(?::\\?[^$}]*)?\\}$`).test(value);
        expect((SECRET_WORD.test(name) || envNames.has(name)) && inline, `${where}: environment entry "${name}" has a value`).toBe(false);
      }
      for (const n of envNames) {
        // `NAME: ${NAME}` (or `${NAME:?message}`) passes the folder's .env value through (ct-radius-refresh), it is not a value
        const inline = new RegExp(`(?<![\\w{])${n}\\s*[=:]\\s*(?!\\$\\{${n}(?::\\?[^$}]*)?\\}\\s*$)\\S`);
        expect(inline.test(code), `${where}: ${n} is set inline`).toBe(false);
      }
    });
  });
});

describe("startup refusals", () => {
  const fakeLogger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as any;
  let savedTls: string | undefined;
  beforeEach(() => { savedTls = process.env.NODE_TLS_REJECT_UNAUTHORIZED; });
  afterEach(() => {
    if (savedTls === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    else process.env.NODE_TLS_REJECT_UNAUTHORIZED = savedTls;
  });

  it("an unencrypted machine key is refused at startup", () => {
    const passphrase = read(path.join(keysDir, "machineKey1Passphrase"));
    expect(() => loadMachineKey(path.join(keysDir, "machineKey1Plain.pem"), passphrase)).toThrow(/not encrypted/);
    // the encrypted twin is accepted, so the refusal is about the missing encryption
    expect(() => loadMachineKey(path.join(keysDir, "machineKey1Encrypted.pem"), passphrase)).not.toThrow();
  });

  it("an unencrypted decryption key is refused", async () => {
    const pwd = read(path.join(keysDir, "privateKey1Passphrase")).trim();
    const backend = { getEncryptedPwd: vi.fn() } as any;
    const service = new CtPasswordService(backend, path.join(keysDir, "privateKey1.pem"), pwd);
    await expect(service.decryptPwd("AAAA")).rejects.toThrow(/not encrypted/);
  });

  it("NODE_TLS_REJECT_UNAUTHORIZED=0 is refused by CtGroupsModule", () => {
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
    expect(() => new CtGroupsModule({} as any, {}, fakeLogger)).toThrow(/NODE_TLS_REJECT_UNAUTHORIZED/);
  });
});
