import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { generateMachineKey, runKeygen } from "../src/keygen.js";
import { loadMachineKey, publicKeyBase64Url } from "../src/core/modules/ct-groups/MachineToken.js";

describe("generateMachineKey", () => {
  let dir: string;
  let keyPath: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "keygen-"));
    keyPath = path.join(dir, "machine.pem");
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("writes a key that loadMachineKey can load", () => {
    generateMachineKey(keyPath, "secret-pass");
    expect(loadMachineKey(keyPath, "secret-pass").asymmetricKeyType).toBe("ed25519");
  });

  it("returns the base64url public key", () => {
    const { publicKey } = generateMachineKey(keyPath, "secret-pass");
    expect(publicKey).toBe(publicKeyBase64Url(loadMachineKey(keyPath, "secret-pass")));
  });

  it("uses file mode 0600", () => {
    generateMachineKey(keyPath, "secret-pass");
    expect(fs.statSync(keyPath).mode & 0o777).toBe(0o600);
  });

  it("refuses to overwrite an existing file", () => {
    generateMachineKey(keyPath, "secret-pass");
    const before = fs.readFileSync(keyPath, "utf8");
    expect(() => generateMachineKey(keyPath, "secret-pass")).toThrow();
    expect(fs.readFileSync(keyPath, "utf8")).toBe(before);
  });

  it("throws on an empty passphrase and creates no file", () => {
    expect(() => generateMachineKey(keyPath, "")).toThrow();
    expect(fs.existsSync(keyPath)).toBe(false);
  });
});

describe("runKeygen", () => {
  let dir: string;
  let saved: string | undefined;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "keygen-run-"));
    saved = process.env.CT_GROUPS_MACHINE_CLIENT_KEY_PWD;
    delete process.env.CT_GROUPS_MACHINE_CLIENT_KEY_PWD;
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.CT_GROUPS_MACHINE_CLIENT_KEY_PWD;
    else process.env.CT_GROUPS_MACHINE_CLIENT_KEY_PWD = saved;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("--env reads a quoted passphrase without the quotes", async () => {
    const envFile = path.join(dir, "var.env");
    const keyPath = path.join(dir, "machine.pem");
    fs.writeFileSync(envFile, 'CT_GROUPS_MACHINE_CLIENT_KEY_PWD="quoted-pass"\n');
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      expect(await runKeygen(["--out", keyPath, "--env", envFile])).toBe(0);
    } finally {
      log.mockRestore();
    }
    expect(loadMachineKey(keyPath, "quoted-pass").asymmetricKeyType).toBe("ed25519");
  });

  it("--help exits 0", async () => {
    const out = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    try {
      expect(await runKeygen(["--help"])).toBe(0);
    } finally {
      out.mockRestore();
    }
  });
});
