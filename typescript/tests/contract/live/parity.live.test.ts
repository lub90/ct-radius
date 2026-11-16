import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import CtPasswordService from "../../../src/core/modules/ct-groups/CtPasswordService.js";
import { guarded } from "./redact.js";
import { loadContractEnv, REPO_DIR, TYPESCRIPT_DIR } from "./setup.js";

/**
 * The parity copies against ct-pass-store at the pinned commit (no ChurchTools call): the committed password-policy
 * cases still match their source, and a ciphertext freshly made by ct-pass-store's own RsaPasswordCipher decrypts
 * with ct-radius' CtPasswordService. RSA-OAEP is randomized, so the check decrypts instead of comparing bytes.
 */
const env = loadContractEnv();
const PARITY_DIR = path.join(TYPESCRIPT_DIR, "tests/parity");
const sha256 = (data: Buffer | string) => crypto.createHash("sha256").update(data).digest("hex");
// Only PATH: no ChurchTools token reaches git or php.
const childEnv = { PATH: process.env.PATH ?? "" };

describe("parity with ct-pass-store at the pinned commit", () => {
  it("the committed password-policy copy matches its source's sha256 (SOURCES.json)", () =>
    guarded(async () => {
      const sources = JSON.parse(fs.readFileSync(path.join(PARITY_DIR, "SOURCES.json"), "utf8")) as Record<string, { source: string; sha256: string }>;
      for (const [copy, { source, sha256: pinned }] of Object.entries(sources)) {
        const upstream = execFileSync("git", ["-C", env.ctPassStoreDir, "show", `${env.commit}:${source}`], { env: childEnv, maxBuffer: 1 << 26 });
        expect(sha256(upstream), `${source} at the pinned commit`).toBe(pinned);
        expect(sha256(fs.readFileSync(path.join(PARITY_DIR, copy))), `committed ${copy}`).toBe(pinned);
      }
    }));

  it("a fresh ciphertext of ct-pass-store's RsaPasswordCipher decrypts with CtPasswordService", () =>
    guarded(async () => {
      const sample = JSON.parse(fs.readFileSync(path.join(PARITY_DIR, "encryption-sample.json"), "utf8"));
      const ciphertext = execFileSync(
        "php",
        [path.join(TYPESCRIPT_DIR, "scripts/make-encryption-sample.php"), env.sandboxDir, path.join(REPO_DIR, sample.publicKeyFile), sample.plaintext],
        { env: childEnv, encoding: "utf8" }
      ).trim();
      expect(ciphertext).not.toBe(sample.ciphertext);
      const keyFile = path.join(REPO_DIR, sample.keyFile);
      const passphrase = fs.readFileSync(path.join(path.dirname(keyFile), "privateKey1Passphrase"), "utf8").trim();
      const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as any;
      const service = new CtPasswordService({ getEncryptedPwd: vi.fn() } as any, keyFile, passphrase, logger);
      expect(await service.decryptPwd(ciphertext)).toBe(sample.plaintext);
    }));
});
