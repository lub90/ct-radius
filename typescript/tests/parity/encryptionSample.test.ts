import { describe, it, expect, vi } from "vitest";
import fs from "fs";
import path from "path";
import CtPasswordService from "../../src/core/modules/ct-groups/CtPasswordService";

// Parity guard: encryption-sample.json was made once by ct-pass-store's own RsaPasswordCipher
// (typescript/scripts/make-encryption-sample.php). ct-radius must still decrypt it.

const sample = JSON.parse(fs.readFileSync(path.join(__dirname, "encryption-sample.json"), "utf8"));
const repoRoot = path.resolve(__dirname, "../../..");
const keysDir = path.dirname(path.join(repoRoot, sample.keyFile));

describe("encryption sample from ct-pass-store", () => {
  it("decryptPwd returns the plaintext the backend encrypted", async () => {
    const pwd = fs.readFileSync(path.join(keysDir, "privateKey1Passphrase"), "utf8").trim();
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as any;
    const service = new CtPasswordService({ getEncryptedPwd: vi.fn() } as any, path.join(repoRoot, sample.keyFile), pwd, logger);
    expect(await service.decryptPwd(sample.ciphertext)).toBe(sample.plaintext);
  });
});
