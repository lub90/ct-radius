import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { generateMachineKey } from "../src/keygen.js";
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
