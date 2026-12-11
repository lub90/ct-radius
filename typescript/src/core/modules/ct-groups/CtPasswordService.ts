import fs from "fs";
import crypto from "crypto";
import { isEncryptedPrivateKey } from "./isEncryptedPrivateKey.js";
import type { PassStoreBackendClient } from "./PassStoreBackendClient.js";
import type pino from "pino";

type KeyObject = crypto.KeyObject;


/** Standard base64 (RFC 4648 section 4) with padding; nothing else, no whitespace inside. */
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export class CtPasswordService {
    private readonly pathToPrivateKey: string;
    private readonly privateKeyPwd: string;
    private readonly backend: Pick<PassStoreBackendClient, "getEncryptedPwd">;
    private readonly logger: pino.Logger

    // Cache for the private key once loaded
    private privateKeyCache: KeyObject | null = null;

    constructor(backend: Pick<PassStoreBackendClient, "getEncryptedPwd">, pathToPrivateKey: string, privateKeyPwd: string, logger: pino.Logger) {
        // We want to prevent accidental use of unencrypted private keys
        if (!privateKeyPwd || privateKeyPwd.trim() === "") {
            throw new Error("Encrypted private key required. Passphrase must not be empty.");
        }

        // Parameter validation described in Module Description
        if (!pathToPrivateKey || pathToPrivateKey.trim() === ""
            || !backend || typeof backend !== "object"
        ) {
            throw new Error("Missing constructor argument");
        }

        if (!logger || typeof logger !== "object") {
            throw new Error("Invalid logger");
        }

        this.logger = logger;
        this.pathToPrivateKey = pathToPrivateKey.trim();
        this.privateKeyPwd = privateKeyPwd.trim();
        this.backend = backend;
    }

    // Returns the cleartext password or undefined if not present
    async getCleartextPwd(userId: number): Promise<string | undefined> {
        const enc = await this.getEncryptedPwd(userId);
        if (enc === undefined) return undefined;
        return await this.decryptPwd(enc);
    }

    // Returns the encrypted password string from backend or undefined if the backend has no entry
    async getEncryptedPwd(userId: number): Promise<string | undefined> {
        if (typeof userId !== "number" || !isFinite(userId) || userId <= 0) {
            throw new Error("Invalid userId");
        }

        return await this.backend.getEncryptedPwd(userId);
    }

    // Decrypts an encrypted password string and returns cleartext
    async decryptPwd(encryptedPwd: string): Promise<string> {
        if (!encryptedPwd || typeof encryptedPwd !== "string" || encryptedPwd.trim().length === 0) {
            throw new Error("encryptedPwd must be a non-empty string");
        }

        // Standard base64 with padding, as the backend sends it (Buffer.from would skip invalid characters)
        const trimmed = encryptedPwd.trim();
        if (!BASE64.test(trimmed)) {
            throw new Error("Encrypted password is not valid base64");
        }
        const encrypted = Buffer.from(trimmed, "base64");


        const plain = await this._decrypt(encrypted);
        return plain.toString("utf8");
    }



    private async _getPrivateKey(): Promise<KeyObject> {
        if (this.privateKeyCache) return this.privateKeyCache;

        // Check that file is really encrypted
        if (!isEncryptedPrivateKey(this.pathToPrivateKey)) {
            throw new Error("Private key is not encrypted");
        }

        // Read the file
        let pemData: Buffer;
        try {
            pemData = await fs.promises.readFile(this.pathToPrivateKey);
        } catch (e) {
            throw new Error(`Could not read private key file '${this.pathToPrivateKey}': ${e instanceof Error ? e.message : String(e)}`);
        }

        // Load the private key with passphrase
        try {
            // createPrivateKey accepts PEM with passphrase
            this.privateKeyCache = crypto.createPrivateKey({ key: pemData, passphrase: this.privateKeyPwd });
            return this.privateKeyCache;
        } catch (e) {
            throw new Error(`Failed to load private key: ${e instanceof Error ? e.message : String(e)}`);
        }
    }

    private async _decrypt(encrypted: Buffer): Promise<Buffer> {
        const keyObj = await this._getPrivateKey();

        try {
            const decrypted = crypto.privateDecrypt(
                {
                    key: keyObj,
                    padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
                    oaepHash: "sha256",
                },
                encrypted
            );
            return decrypted;
        } catch (e) {
            throw new Error(`Decryption failed: ${e instanceof Error ? e.message : String(e)}`);
        }
    }
}

export default CtPasswordService;
