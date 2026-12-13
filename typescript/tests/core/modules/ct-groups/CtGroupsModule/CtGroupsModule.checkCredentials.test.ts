import { describe, it, expect, beforeEach, vi } from "vitest";
import { CtGroupsModule } from "../../../../../src/core/modules/ct-groups/CtGroupsModule";
import fs from "fs";
import path from "path";

const keys = path.resolve(__dirname, "..", "fixtures", "keys");
const read = (f: string) => fs.readFileSync(path.join(keys, f), "utf8").trim();

function moduleWith(credentials: Record<string, unknown> = {}) {
    const base = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../authorize-fixtures/fullyDefined/config.json"), "utf8"));
    const cfg = {
        ...base,
        credentials: {
            ...base.credentials,
            pathToPrivateDecryptionKey: path.join(keys, "privateKey1Encrypted.pem"),
            pathToMachineClientKey: path.join(keys, "machineKey1Encrypted.pem"),
            ...credentials,
        },
    };
    return new CtGroupsModule({} as any, cfg, { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as any);
}

describe("CtGroupsModule.checkCredentials (start check, no network)", () => {
    beforeEach(() => {
        process.env.CT_API_TOKEN = "token";
        process.env.CT_GROUPS_PRIVATE_DECRYPTION_KEY_PWD = read("privateKey1Passphrase");
        process.env.CT_GROUPS_MACHINE_CLIENT_KEY_PWD = read("machineKey1Passphrase");
        vi.unstubAllGlobals();
    });

    it("resolves when both keys load with their passphrases, without any request", async () => {
        const fetchMock = vi.fn();
        vi.stubGlobal("fetch", fetchMock);
        await expect(moduleWith().checkCredentials()).resolves.toBeUndefined();
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("names a missing passphrase", async () => {
        delete process.env.CT_GROUPS_MACHINE_CLIENT_KEY_PWD;
        await expect(moduleWith().checkCredentials()).rejects.toThrow(
            "ct-groups: CT_GROUPS_MACHINE_CLIENT_KEY_PWD must be set for member logins"
        );
    });

    it("fails for a wrong decryption passphrase, without the passphrase in the message", async () => {
        const wrong = "x".repeat(16);
        process.env.CT_GROUPS_PRIVATE_DECRYPTION_KEY_PWD = wrong;
        const err = await moduleWith().checkCredentials().catch((e: Error) => e);
        expect(err).toBeInstanceOf(Error);
        expect((err as Error).message).toMatch(/private key/i);
        expect((err as Error).message).not.toContain(wrong);
    });

    it("fails for a wrong machine key passphrase, without the passphrase in the message", async () => {
        const wrong = "y".repeat(16);
        process.env.CT_GROUPS_MACHINE_CLIENT_KEY_PWD = wrong;
        const err = await moduleWith().checkCredentials().catch((e: Error) => e);
        expect((err as Error).message).toMatch(/cannot be decrypted/);
        expect((err as Error).message).not.toContain(wrong);
    });

    it("fails for a missing decryption key file", async () => {
        const err = await moduleWith({ pathToPrivateDecryptionKey: path.join(keys, "no-such.pem") }).checkCredentials().catch((e: Error) => e);
        expect(err).toBeInstanceOf(Error);
    });
});
