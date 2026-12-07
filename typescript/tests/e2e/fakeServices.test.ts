import { spawn } from "node:child_process";
import crypto from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import dotenv from "dotenv";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMachineToken, loadMachineKey } from "../../src/core/modules/ct-groups/MachineToken.js";
import { trustTestCa } from "../fakes/testCa.js";
import { ntHash, startFakeServices, type FakeServices } from "./fakeServices.js";

let dir: string;
let services: FakeServices;
let restore: () => void;

const control = async (path: string, body?: unknown) => {
  const res = await fetch(`${services.controlUrl}${path}`, body === undefined
    ? {}
    : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as any };
};

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "ct-radius-e2e-test-"));
  services = await startFakeServices(dir);
  restore = trustTestCa(readFileSync(join(dir, "ca.pem"), "utf8"));
});
afterAll(async () => {
  await services?.stop();
  restore?.();
  rmSync(dir, { recursive: true, force: true });
});

describe("fakeServices", () => {
  it("writes config, env, ca and sentinels; control endpoints change state", async () => {
    // Files
    const sentinels = JSON.parse(readFileSync(join(dir, "sentinels.json"), "utf8"));
    const values = Object.values(sentinels.secrets) as string[];
    expect(Object.keys(sentinels.secrets)).toEqual(
      expect.arrayContaining(["CT_API_TOKEN", "decryptionKeyPassphrase", "machineKeyPassphrase", "annaPassword", "benPassword", "annaPasswordChanged", "guestPassword1", "guestPassword2", "guestPassword3"])
    );
    expect(new Set(values).size).toBe(values.length);
    for (const name of Object.keys(sentinels.ntHashes)) expect(sentinels.ntHashes[name]).toBe(ntHash(sentinels.secrets[name]));

    const env = dotenv.parse(readFileSync(join(dir, ".env")));
    expect(env.CT_SERVER_URL).toBe(services.ct.url);
    expect(env.CT_API_TOKEN).toBe(sentinels.secrets.CT_API_TOKEN);
    expect(env.CT_GROUPS_PRIVATE_DECRYPTION_KEY_PWD).toBe(sentinels.secrets.decryptionKeyPassphrase);
    expect(env.CT_GROUPS_MACHINE_CLIENT_KEY_PWD).toBe(sentinels.secrets.machineKeyPassphrase);

    const config = JSON.parse(readFileSync(join(dir, "config.json"), "utf8"));
    const configText = JSON.stringify(config);
    for (const v of values) expect(configText).not.toContain(v);
    expect(config["ct-groups"].credentials.backendUrl).toBe(services.backend.url);
    expect(config["ct-groups"].pathToCacheFile.startsWith(dir)).toBe(true);
    expect(config["ct-guests"].cachePath.startsWith(dir)).toBe(true);
    expect(readFileSync(join(dir, "ca.pem"), "utf8")).toMatch(/^-----BEGIN CERTIFICATE-----/);
    expect(readFileSync(join(dir, "control.url"), "utf8")).toBe(services.controlUrl);
    expect(services.controlUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    // Both keys are encrypted with their passphrase
    const decryptionPem = readFileSync(config["ct-groups"].credentials.pathToPrivateDecryptionKey, "utf8");
    expect(decryptionPem).toMatch(/^-----BEGIN ENCRYPTED PRIVATE KEY-----/);
    const decryptionKey = crypto.createPrivateKey({ key: decryptionPem, passphrase: sentinels.secrets.decryptionKeyPassphrase });
    const machineKey = loadMachineKey(config["ct-groups"].credentials.pathToMachineClientKey, sentinels.secrets.machineKeyPassphrase);

    // Calls: a ChurchTools request is counted per path, reset clears it
    expect((await control("/calls")).body).toEqual({ ct: {}, backend: 0 });
    const persons = await fetch(`${services.ct.url}/api/persons`, { headers: { Authorization: `Login ${sentinels.secrets.CT_API_TOKEN}` } });
    expect(persons.status).toBe(200);
    expect((await control("/calls")).body).toEqual({ ct: { "/persons": 1 }, backend: 0 });
    expect((await control("/reset-calls", {})).status).toBe(200);
    expect((await control("/calls")).body).toEqual({ ct: {}, backend: 0 });

    // set-password: the backend's entry decrypts to the new password with the configured key
    const seed = JSON.parse(readFileSync(join(dir, "seed.json"), "utf8"));
    const anna = seed.users.anna.personId;
    expect((await control("/set-password", { personId: anna, password: sentinels.secrets.annaPasswordChanged })).status).toBe(200);
    const entry = await fetch(`${services.backend.url}/v1/entries/${anna}`, {
      headers: { Authorization: `Bearer ${await createMachineToken(machineKey, "ct-radius", services.backend.url)}` }
    });
    expect(entry.status).toBe(200);
    const { secondaryPwd } = (await entry.json()) as { secondaryPwd: string };
    const plain = crypto.privateDecrypt(
      { key: decryptionKey, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" },
      Buffer.from(secondaryPwd, "base64")
    );
    expect(plain.toString("utf8")).toBe(sentinels.secrets.annaPasswordChanged);
    expect((await control("/calls")).body.backend).toBe(1);

    // down: both services can be switched off and on again
    expect((await control("/down", { service: "ct", down: true })).status).toBe(200);
    expect(services.ct.down).toBe(true);
    await expect(fetch(`${services.ct.url}/api/persons`)).rejects.toThrow();
    expect((await control("/down", { service: "ct", down: false })).status).toBe(200);
    expect(services.ct.down).toBe(false);
    expect((await control("/down", { service: "backend", down: true })).status).toBe(200);
    expect(services.backend.down).toBe(true);
    expect((await control("/down", { service: "backend", down: false })).status).toBe(200);
    expect(services.backend.down).toBe(false);

    // Bad requests are refused
    expect((await control("/down", { service: "other", down: true })).status).toBe(400);
    expect((await control("/set-password", { personId: "x", password: "y" })).status).toBe(400);
    expect((await control("/nothing")).status).toBe(404);
  });

  it("machine-client registers a key from keygen's output; the backend then accepts only that key", async () => {
    const sentinels = JSON.parse(readFileSync(join(dir, "sentinels.json"), "utf8"));
    const config = JSON.parse(readFileSync(join(dir, "config.json"), "utf8"));
    const oldKey = loadMachineKey(config["ct-groups"].credentials.pathToMachineClientKey, sentinels.secrets.machineKeyPassphrase);
    const anna = JSON.parse(readFileSync(join(dir, "seed.json"), "utf8")).users.anna.personId;
    const read = async (key: crypto.KeyObject) =>
      (await fetch(`${services.backend.url}/v1/entries/${anna}`, {
        headers: { Authorization: `Bearer ${await createMachineToken(key, "ct-radius", services.backend.url)}` }
      })).status;

    const { privateKey } = crypto.generateKeyPairSync("ed25519");
    const publicKey = crypto.createPublicKey(privateKey).export({ format: "jwk" }).x; // as keygen prints it
    expect((await control("/machine-client", { id: "ct-radius", publicKey })).status).toBe(200);
    expect(await read(privateKey)).toBe(200);
    expect(await read(oldKey)).not.toBe(200);

    expect((await control("/machine-client", { id: "ct-radius", publicKey: "not-a-key" })).status).toBe(400);
    expect((await control("/machine-client", { id: "", publicKey })).status).toBe(400);
  });

  it("ntHash is the MD4 of the UTF-16LE password", () => {
    expect(ntHash("password")).toBe("8846f7eaee8fb117ad06bdd830b7586c");
    expect(ntHash("")).toBe("31d6cfe0d16ae931b73c59d7e0c089c0");
  });

  it("the command line writes control.url last and ends cleanly on SIGTERM", async () => {
    const cliDir = mkdtempSync(join(tmpdir(), "ct-radius-e2e-cli-"));
    try {
      const child = spawn(process.execPath, ["--import", "tsx", join(__dirname, "fakeServices.ts"), "--dir", cliDir], { stdio: "ignore" });
      const exited = new Promise<number | null>((resolve) => child.on("exit", (code) => resolve(code)));
      for (let i = 0; i < 300 && !existsSync(join(cliDir, "control.url")); i++) await new Promise((r) => setTimeout(r, 100));
      expect(existsSync(join(cliDir, "control.url"))).toBe(true);
      for (const f of ["config.json", ".env", "ca.pem", "sentinels.json", "seed.json"]) expect(existsSync(join(cliDir, f))).toBe(true);
      const url = readFileSync(join(cliDir, "control.url"), "utf8");
      expect((await fetch(`${url}/calls`)).status).toBe(200);
      child.kill("SIGTERM");
      expect(await exited).toBe(0);
    } finally {
      rmSync(cliDir, { recursive: true, force: true });
    }
  }, 40_000);
});
