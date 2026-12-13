import { describe, it, expect } from "vitest";
import crypto from "crypto";
import path from "path";
import fs from "fs";
import { jwtVerify } from "jose";
import {
  loadMachineKey,
  createMachineToken,
  publicKeyBase64Url,
} from "../../../../src/core/modules/ct-groups/MachineToken";

const dir = path.resolve(__dirname, "fixtures", "keys");
const encPath = path.join(dir, "machineKey1Encrypted.pem");
const plainPath = path.join(dir, "machineKey1Plain.pem");
const rsaPath = path.join(dir, "rsaNotEd25519Encrypted.pem");
const publicTxtPath = path.join(dir, "machineKey1Public.txt");
const passphrase = fs.readFileSync(path.join(dir, "machineKey1Passphrase"), "utf8");

describe("MachineToken", () => {
  it("signs a token the public key verifies, with the backend's header and claims", async () => {
    const key = loadMachineKey(encPath, passphrase);
    const jwt = await createMachineToken(key, "ct-radius", "https://pass.example.org", 1_800_000_000);
    const pub = crypto.createPublicKey(key);
    const { payload, protectedHeader } = await jwtVerify(jwt, pub, { currentDate: new Date(1_800_000_010_000) });
    expect(protectedHeader).toEqual({ alg: "EdDSA", typ: "JWT", kid: "ct-radius" });
    expect(payload.iss).toBe("ct-radius");
    expect(payload.sub).toBe("ct-radius");
    expect(payload.aud).toBe("https://pass.example.org");
    expect(payload.iat).toBe(1_800_000_000);
    expect(payload.exp).toBe(1_800_000_060);
    expect(payload.jti).toMatch(/^[0-9a-f]{32}$/);
  });

  it("uses the current time when nowSeconds is omitted", async () => {
    const key = loadMachineKey(encPath, passphrase);
    const before = Math.floor(Date.now() / 1000);
    const jwt = await createMachineToken(key, "ct-radius", "https://pass.example.org");
    const { payload } = await jwtVerify(jwt, crypto.createPublicKey(key));
    expect(payload.iat).toBeGreaterThanOrEqual(before);
    expect(payload.iat).toBeLessThanOrEqual(before + 5);
  });

  it("uses a new jti on every call", async () => {
    const key = loadMachineKey(encPath, passphrase);
    const a = await createMachineToken(key, "ct-radius", "https://pass.example.org", 1_800_000_000);
    const b = await createMachineToken(key, "ct-radius", "https://pass.example.org", 1_800_000_000);
    const pub = crypto.createPublicKey(key);
    const opts = { currentDate: new Date(1_800_000_010_000) };
    const ja = (await jwtVerify(a, pub, opts)).payload.jti;
    const jb = (await jwtVerify(b, pub, opts)).payload.jti;
    expect(ja).not.toBe(jb);
  });

  it("rejects an unencrypted key", () => {
    expect(() => loadMachineKey(plainPath, passphrase)).toThrow(/not encrypted/);
  });

  it("rejects an unreadable file, naming the path", () => {
    const missing = path.join(dir, "missing.pem");
    expect(() => loadMachineKey(missing, passphrase)).toThrow(missing);
  });

  it("rejects a wrong passphrase without echoing it", () => {
    let message = "";
    try {
      loadMachineKey(encPath, "wrong-pass");
    } catch (e: any) {
      message = String(e.message);
    }
    expect(message).not.toBe("");
    expect(message).toContain(encPath);
    expect(message).not.toContain("wrong-pass");
  });

  it("rejects a non-Ed25519 key", () => {
    expect(() => loadMachineKey(rsaPath, passphrase)).toThrow(/ed25519/i);
  });

  it("exports the public key as 43-char base64url of 32 bytes", () => {
    const x = publicKeyBase64Url(loadMachineKey(encPath, passphrase));
    expect(x).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(x, "base64url")).toHaveLength(32);
    expect(Buffer.from(x, "base64url").toString("base64url")).toBe(x);
    expect(x).toBe(fs.readFileSync(publicTxtPath, "utf8").trim());
  });
});
