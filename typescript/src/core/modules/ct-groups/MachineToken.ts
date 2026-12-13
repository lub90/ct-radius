import fs from "fs";
import crypto from "crypto";
import { SignJWT } from "jose";
import { isEncryptedPrivateKey } from "./isEncryptedPrivateKey.js";

const TOKEN_LIFETIME_SECONDS = 60;

/**
 * Loads the encrypted Ed25519 machine key. Error messages name the path,
 * never the passphrase.
 */
export function loadMachineKey(path: string, passphrase: string): crypto.KeyObject {
  let pem: string;
  try {
    pem = fs.readFileSync(path, "utf8");
  } catch {
    throw new Error(`Machine key file "${path}" cannot be read`);
  }

  if (!isEncryptedPrivateKey(path)) {
    throw new Error(`Machine key "${path}" is not encrypted`);
  }

  let key: crypto.KeyObject;
  try {
    key = crypto.createPrivateKey({ key: pem, format: "pem", passphrase });
  } catch {
    throw new Error(`Machine key "${path}" cannot be decrypted (wrong passphrase or invalid key)`);
  }

  if (key.asymmetricKeyType !== "ed25519") {
    throw new Error(`Machine key "${path}" must be an ed25519 key, got ${key.asymmetricKeyType}`);
  }
  return key;
}

/** Signs a short-lived EdDSA JWT for the ct-pass-store backend. */
export async function createMachineToken(
  key: crypto.KeyObject,
  clientId: string,
  audience: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<string> {
  return await new SignJWT({})
    .setProtectedHeader({ alg: "EdDSA", typ: "JWT", kid: clientId })
    .setIssuer(clientId)
    .setSubject(clientId)
    .setAudience(audience)
    .setIssuedAt(nowSeconds)
    .setExpirationTime(nowSeconds + TOKEN_LIFETIME_SECONDS)
    .setJti(crypto.randomBytes(16).toString("hex"))
    .sign(key);
}

/** Public key as base64url JWK `x` (43 chars). */
export function publicKeyBase64Url(key: crypto.KeyObject): string {
  return crypto.createPublicKey(key).export({ format: "jwk" }).x as string;
}
