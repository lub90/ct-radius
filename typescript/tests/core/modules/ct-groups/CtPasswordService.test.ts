import { describe, it, expect, vi, beforeEach } from "vitest";
import crypto from "crypto";
import path from "path";
import fs from "fs";
import { BackendError } from "../../../../src/core/modules/ct-groups/PassStoreBackendClient";
import CtPasswordService from "../../../../src/core/modules/ct-groups/CtPasswordService";

describe("CtPasswordService", () => {


  const fixturesDir = path.resolve(__dirname, "fixtures", "keys");
  const privateKeyPlain = path.join(fixturesDir, "privateKey1.pem");
  const privateKeyEncrypted = path.join(fixturesDir, "privateKey1Encrypted.pem");
  const passphraseFile = path.join(fixturesDir, "privateKey1Passphrase");
  const privateKeyPwd = fs.readFileSync(passphraseFile, "utf8").trim();
  const publicKey = path.join(fixturesDir, "publicKey1.pem");

  const fakeBackend = {
    getEncryptedPwd: vi.fn()
  } as any;
  const fakeLogger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as any;

  beforeEach(async () => {
    vi.restoreAllMocks();
  });




  /*
   *Constructor tests
   */

  it("constructor throws when any argument is undefined", () => {
    expect(() => new CtPasswordService(undefined as any, privateKeyEncrypted, privateKeyPwd, fakeLogger)).toThrow();
    expect(() => new CtPasswordService(fakeBackend, undefined as any, privateKeyPwd, fakeLogger)).toThrow();
    expect(() => new CtPasswordService(fakeBackend, privateKeyEncrypted, undefined as any, fakeLogger)).toThrow();
    expect(() => new CtPasswordService(fakeBackend, privateKeyEncrypted, privateKeyPwd, undefined as any)).toThrow();
  });

  it("constructor throws when any argument is null", () => {
    expect(() => new CtPasswordService(null as any, privateKeyEncrypted, privateKeyPwd, fakeLogger)).toThrow();
    expect(() => new CtPasswordService(fakeBackend, null as any, privateKeyPwd, fakeLogger)).toThrow();
    expect(() => new CtPasswordService(fakeBackend, privateKeyEncrypted, null as any, fakeLogger)).toThrow();
    expect(() => new CtPasswordService(fakeBackend, privateKeyEncrypted, privateKeyPwd, null as any)).toThrow();
  });

  it("constructor throws when any argument is an empty string", () => {
    expect(() => new CtPasswordService(fakeBackend, "", privateKeyPwd, fakeLogger)).toThrow();
    expect(() => new CtPasswordService(fakeBackend, privateKeyEncrypted, "", fakeLogger)).toThrow();
  });


  it("constructor throws when any argument is a whitespace-only string", () => {
    expect(() => new CtPasswordService(fakeBackend, " ", privateKeyPwd, fakeLogger)).toThrow();
    expect(() => new CtPasswordService(fakeBackend, privateKeyEncrypted, " ", fakeLogger)).toThrow();
  });


  it("constructor checks that no unencrypted private keys are allowed", () => {
    expect(() => new CtPasswordService(fakeBackend, privateKeyPlain, "", fakeLogger)).toThrow();
    expect(() => new CtPasswordService(fakeBackend, privateKeyPlain, " ", fakeLogger)).toThrow();
  });

  it("constructor throws when backend is not an object", () => {
    expect(() => new CtPasswordService("not-object" as any, privateKeyEncrypted, privateKeyPwd, fakeLogger)).toThrow();
  });

  it("constructor throws when logger is not an object", () => {
    expect(() => new CtPasswordService(fakeBackend, privateKeyEncrypted, privateKeyPwd, "not-object" as any)).toThrow();
  });








  /*
   *getEncryptedPwd tests
   */

  // Helper to encrypt with provided public key and return base64 string
  function encryptWithPublic(cleartext: string): string {
    const pub = fs.readFileSync(publicKey, "utf8");
    const encrypted = crypto.publicEncrypt(
      {
        key: pub,
        oaepHash: "sha256",
        padding: crypto.constants.RSA_PKCS1_OAEP_PADDING
      },
      Buffer.from(cleartext, "utf8")
    );
    return encrypted.toString("base64");
  }

  it("getEncryptedPwd rejects for invalid userId values", async () => {
    const instance = new CtPasswordService(fakeBackend, privateKeyEncrypted, privateKeyPwd, fakeLogger);
    await expect(instance.getEncryptedPwd(0 as any)).rejects.toThrow();
    await expect(instance.getEncryptedPwd(-5 as any)).rejects.toThrow();
    await expect(instance.getEncryptedPwd(NaN as any)).rejects.toThrow();
    await expect(instance.getEncryptedPwd(("abc" as unknown) as number)).rejects.toThrow();
    await expect(instance.getEncryptedPwd(undefined as any)).rejects.toThrow();
    await expect(instance.getEncryptedPwd(null as any)).rejects.toThrow();
  });

  it("invalid userId is rejected before calling the backend", async () => {
    fakeBackend.getEncryptedPwd.mockClear();
    const instance = new CtPasswordService(fakeBackend, privateKeyEncrypted, privateKeyPwd, fakeLogger);
    await expect(instance.getEncryptedPwd(0)).rejects.toThrow("Invalid userId");
    expect(fakeBackend.getEncryptedPwd).not.toHaveBeenCalled();
  });

  it("getCleartextPwd decrypts the backend's ciphertext", async () => {
    fakeBackend.getEncryptedPwd.mockReset();
    fakeBackend.getEncryptedPwd.mockResolvedValueOnce(encryptWithPublic("Test1234!pass"));
    const instance = new CtPasswordService(fakeBackend, privateKeyEncrypted, privateKeyPwd, fakeLogger);
    await expect(instance.getCleartextPwd(123)).resolves.toBe("Test1234!pass");
    expect(fakeBackend.getEncryptedPwd).toHaveBeenCalledWith(123);
  });

  it("getCleartextPwd returns undefined when the backend has no entry", async () => {
    fakeBackend.getEncryptedPwd.mockReset();
    fakeBackend.getEncryptedPwd.mockResolvedValueOnce(undefined);
    const instance = new CtPasswordService(fakeBackend, privateKeyEncrypted, privateKeyPwd, fakeLogger);
    await expect(instance.getCleartextPwd(123)).resolves.toBeUndefined();
  });

  it("backend errors propagate", async () => {
    fakeBackend.getEncryptedPwd.mockReset();
    fakeBackend.getEncryptedPwd.mockRejectedValueOnce(new BackendError("boom", 500));
    const instance = new CtPasswordService(fakeBackend, privateKeyEncrypted, privateKeyPwd, fakeLogger);
    await expect(instance.getCleartextPwd(123)).rejects.toBeInstanceOf(BackendError);
  });




  /*
   *decryptPwd tests
   */

  it("decryptPwd does not decrypt the payloads using a plain private key if a passphrase is provided", async () => {
    const instance = new CtPasswordService(fakeBackend, privateKeyPlain, "abc", fakeLogger);

    const payloads = [
      "lowercaseletters",
      "1234567890",
      "special!@#$%^&*()",
      "mix3dChars!@#123abc",
      "abc",
      "p@ssw0rd!",
      "42-meaning"
    ];

    for (const p of payloads) {
      const enc = encryptWithPublic(p);
      await expect(instance.decryptPwd(enc)).rejects.toThrow();
    }
  });

  it("decryptPwd decrypts payloads using encrypted private key and passphrase", async () => {
    const instance = new CtPasswordService(fakeBackend, privateKeyEncrypted, privateKeyPwd, fakeLogger);

    const payloads = [
      "lowercaseletters",
      "1234567890",
      "special!@#$%^&*()",
      "mix3dChars!@#123abc",
      "abc",
      "p@ssw0rd!",
      "42-meaning"
    ];

    for (const p of payloads) {
      const enc = encryptWithPublic(p);
      await expect(instance.decryptPwd(enc)).resolves.toBe(p);
    }
  });

  it("decryptPwd throws when private key file is missing or passphrase wrong", async () => {
    const instanceMissing = new CtPasswordService(fakeBackend, path.join(fixturesDir, "no-such.pem"), privateKeyPwd, fakeLogger);
    await expect(instanceMissing.decryptPwd("xxx")).rejects.toThrow();

    // wrong passphrase for encrypted key
    const instanceWrong = new CtPasswordService(fakeBackend, privateKeyEncrypted, "wrong-pass", fakeLogger);
    const enc = encryptWithPublic("willfail");
    await expect(instanceWrong.decryptPwd(enc)).rejects.toThrow();
  });

  it("decryptPwd throws for invalid encryptedPwd inputs", async () => {
    const instance = new CtPasswordService(fakeBackend, privateKeyEncrypted, privateKeyPwd, fakeLogger);

    await expect(instance.decryptPwd("")).rejects.toThrow();
    await expect(instance.decryptPwd("not-base64")).rejects.toThrow();
    await expect(instance.decryptPwd(undefined as any)).rejects.toThrow();
    await expect(instance.decryptPwd(null as any)).rejects.toThrow();
  });

  it.each([
    ["a character outside base64", "abc$defg"],
    ["a length that is not a multiple of 4", "abcde"],
    ["padding in the middle", "ab=cdefg"],
    ["base64url characters", "ab-_cdef"],
    ["whitespace inside", "abcd efgh"],
  ])("decryptPwd rejects %s with the base64 message (before any decryption)", async (_what, input) => {
    const instance = new CtPasswordService(fakeBackend, privateKeyEncrypted, privateKeyPwd, fakeLogger);
    await expect(instance.decryptPwd(input)).rejects.toThrow("Encrypted password is not valid base64");
  });

  it("decryptPwd accepts the backend's padded base64 with surrounding whitespace", async () => {
    const instance = new CtPasswordService(fakeBackend, privateKeyEncrypted, privateKeyPwd, fakeLogger);
    const enc = encryptWithPublic("padded!");
    expect(enc).toMatch(/=$/);
    await expect(instance.decryptPwd(`  ${enc}\n`)).resolves.toBe("padded!");
  });







  /*
   *getCleartextPwd tests
   */

  it("getCleartextPwd integrates getEncryptedPwd and decryptPwd properly", async () => {
    const instance = new CtPasswordService(fakeBackend, privateKeyEncrypted, privateKeyPwd, fakeLogger);
    const getEncryptedSpy = vi.spyOn(instance as any, "getEncryptedPwd");
    const decryptSpy = vi.spyOn(instance as any, "decryptPwd");

    // 1) Happy path
    const good = encryptWithPublic("ok-val");
    getEncryptedSpy.mockResolvedValueOnce(good);

    await expect(instance.getCleartextPwd(11)).resolves.toBe("ok-val");
    expect(getEncryptedSpy).toHaveBeenCalledWith(11);
    expect(decryptSpy).toHaveBeenCalledWith(good);

    // 2) getEncryptedPwd returns undefined
    getEncryptedSpy.mockResolvedValueOnce(undefined as any);
    decryptSpy.mockClear();

    await expect(instance.getCleartextPwd(12)).resolves.toBeUndefined();
    expect(getEncryptedSpy).toHaveBeenCalledWith(12);
    expect(decryptSpy).not.toHaveBeenCalled();

    // 3) getEncryptedPwd rejects
    const err = new Error("net");
    getEncryptedSpy.mockRejectedValueOnce(err);
    decryptSpy.mockClear();

    await expect(instance.getCleartextPwd(13)).rejects.toThrow("net");
    expect(decryptSpy).not.toHaveBeenCalled();

    // 4) decryptPwd rejects even though getEncryptedPwd succeeded
    const encrypted = encryptWithPublic("should-fail");
    getEncryptedSpy.mockResolvedValueOnce(encrypted);
    const decryptErr = new Error("decrypt failed");
    decryptSpy.mockRejectedValueOnce(decryptErr);

    await expect(instance.getCleartextPwd(14)).rejects.toThrow("decrypt failed");
    expect(getEncryptedSpy).toHaveBeenCalledWith(14);
    expect(decryptSpy).toHaveBeenCalledWith(encrypted);
  });


});
