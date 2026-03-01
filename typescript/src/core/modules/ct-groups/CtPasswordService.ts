import fs from "fs";
import crypto from "crypto";
import { isEncryptedPrivateKey } from "./isEncryptedPrivateKey.js";
import { ExtensionData } from "../../../ct-utils/lib/ExtensionData.js";
import { CT_GROUPS } from "./constants.js";
import type pino from "pino";

type KeyObject = crypto.KeyObject;

export class CtPasswordService {
    private readonly pathToPrivateKey: string;
    private readonly privateKeyPwd: string;
    private readonly extensionData: ExtensionData;
    private readonly logger: pino.Logger

    // Cache for the private key once loaded
    private privateKeyCache: KeyObject | null = null;

    constructor(extensionData: ExtensionData, pathToPrivateKey: string, privateKeyPwd: string, logger: pino.Logger) {
        // We want to prevent accidental use of unencrypted private keys
        if (!privateKeyPwd || privateKeyPwd.trim() === "") {
            throw new Error("Encrypted private key required. Passphrase must not be empty.");
        }

        // Parameter validation described in Module Description
        if (!pathToPrivateKey || pathToPrivateKey.trim() === ""
            || !extensionData || typeof extensionData !== "object"
        ) {
            throw new Error("Missing constructor argument");
        }

        if (!logger || typeof logger !== "object") {
            throw new Error("Invalid logger");
        }

        this.logger = logger;
        this.pathToPrivateKey = pathToPrivateKey.trim();
        this.privateKeyPwd = privateKeyPwd.trim();
        this.extensionData = extensionData;
    }

    // Returns the cleartext password or undefined if not present
    async getCleartextPwd(userId: number): Promise<string | undefined> {
        const enc = await this.getEncryptedPwd(userId);
        if (enc === undefined) return undefined;
        return await this.decryptPwd(enc);
    }

    // Returns the encrypted password string from backend or undefined if 404
    async getEncryptedPwd(userId: number): Promise<string | undefined> {
        if (typeof userId !== "number" || !isFinite(userId) || userId <= 0) {
            throw new Error("Invalid userId");
        }

        const entries = await this.extensionData.getCategoryData(CT_GROUPS.CT_PASS_STORE_PASSWORD_CATEGORY_NAME);
        for (const entry of entries) {
            let parsed;
            try {
                parsed = JSON.parse(entry.value);
            } catch (e) {
                this.logger.warn(`Skipping invalid password entry with id ${entry.id} for user ${userId}: value is not valid JSON`);
                continue;
            }
            if (parsed.personId === userId) {
                const pwd = parsed.secondaryPwd;
                if (typeof pwd === "string" && pwd.trim() !== "") {
                    return pwd.trim();
                } else {
                    throw new Error(`secondaryPwd entry missing for userId ${userId}`);
                }
            }
        }

        return undefined;
    }

    // Decrypts an encrypted password string and returns cleartext
    async decryptPwd(encryptedPwd: string): Promise<string> {
        if (!encryptedPwd || typeof encryptedPwd !== "string" || encryptedPwd.trim().length === 0) {
            throw new Error("encryptedPwd must be a non-empty string");
        }

        // Expect base64 string
        const trimmed = encryptedPwd.trim();
        const encrypted = Buffer.from(trimmed, "base64");

        // Check if decoding was valid base64
        if (encrypted.length === 0 && trimmed.length > 0) {
            throw new Error("Encrypted password is not valid base64");
        }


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
        } catch (e: any) {
            throw new Error(`Could not read private key file '${this.pathToPrivateKey}': ${e?.message ?? e}`);
        }

        // Load the private key with passphrase
        try {
            // createPrivateKey accepts PEM with passphrase
            this.privateKeyCache = crypto.createPrivateKey({ key: pemData, passphrase: this.privateKeyPwd });
            return this.privateKeyCache;
        } catch (e: any) {
            throw new Error(`Failed to load private key: ${e?.message ?? e}`);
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
                } as any,
                encrypted
            );
            return decrypted;
        } catch (e: any) {
            throw new Error(`Decryption failed: ${e?.message ?? e}`);
        }
    }
}

export default CtPasswordService;
