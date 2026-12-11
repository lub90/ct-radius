import { describe, it, expect, beforeEach, vi } from "vitest";
import { FixtureLoader } from "../../../../helpers/FixtureLoader.ts";
import { CtGroupsModule } from "../../../../../src/core/modules/ct-groups/CtGroupsModule.ts";
import dotenv from "dotenv";
import fs from "fs";
import path from "path";

/** A JSON fixture, parsed fresh on every call (a shared require() cache would let one test's change leak into the next). */
function loadJson(p: string) {
    return JSON.parse(fs.readFileSync(path.resolve(__dirname, p), "utf8"));
}


function fakeClient() {
    return {} as any;
}

function fakeLogger() {
    return { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as any;
}

describe("CtGroupsModule constructor & config loading", () => {
    const fixtures = new FixtureLoader("./tests/core/modules/ct-groups/fixtures");
    const validConfigs = fixtures.getValidConfigs();
    const invalidConfigs = fixtures.getInvalidConfigs();
    const validEnvs = fixtures.getValidEnvs();
    const invalidEnvs = fixtures.getInvalidEnvs();

    beforeEach(() => {
        // ensure env cleared
        delete process.env.CT_GROUPS_PRIVATE_DECRYPTION_KEY_PWD;
        delete process.env.CT_API_TOKEN;
        delete process.env.CT_GROUPS_MACHINE_CLIENT_KEY_PWD;
        delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    });

    it("loads valid configs when env variables present", async () => {
        process.env.CT_GROUPS_PRIVATE_DECRYPTION_KEY_PWD = "pwd";
        process.env.CT_API_TOKEN = "token";
        process.env.CT_GROUPS_MACHINE_CLIENT_KEY_PWD = "mpwd";

        for (const cfg of validConfigs) {
            const raw = loadJson(cfg);
            expect(() => new CtGroupsModule(fakeClient(), raw, fakeLogger())).not.toThrow();
        }
    });

    it("throws for invalid configs", async () => {
        process.env.CT_GROUPS_PRIVATE_DECRYPTION_KEY_PWD = "pwd";
        process.env.CT_API_TOKEN = "token";
        process.env.CT_GROUPS_MACHINE_CLIENT_KEY_PWD = "mpwd";

        for (const cfg of invalidConfigs) {
            const raw = loadJson(cfg);
            expect(() => new CtGroupsModule(fakeClient(), raw, fakeLogger())).toThrow();
        }
    });

    it("accepts valid env files", async () => {
        for (const envPath of validEnvs) {
            delete process.env.CT_GROUPS_PRIVATE_DECRYPTION_KEY_PWD;
            delete process.env.CT_API_TOKEN;
            delete process.env.CT_GROUPS_MACHINE_CLIENT_KEY_PWD;

            const envContent = fs.readFileSync(envPath, "utf8");
            const parsed = dotenv.parse(envContent);
            Object.assign(process.env, parsed);

            const raw = loadJson(validConfigs[0]);
            expect(() => new CtGroupsModule(fakeClient(), raw, fakeLogger())).not.toThrow();

            Object.keys(parsed).forEach(k => delete process.env[k]);
        }
    });

    it("constructs without the passphrases and the API token (the refresh service has only the ChurchTools values)", async () => {
        // these env files lack a passphrase or the token: fine for the module, a member login checks the passphrases
        for (const envPath of invalidEnvs) {
            delete process.env.CT_GROUPS_PRIVATE_DECRYPTION_KEY_PWD;
            delete process.env.CT_API_TOKEN;
            delete process.env.CT_GROUPS_MACHINE_CLIENT_KEY_PWD;

            const envContent = fs.readFileSync(envPath, "utf8");
            const parsed = dotenv.parse(envContent);
            Object.assign(process.env, parsed);

            const raw = loadJson(validConfigs[0]);
            expect(() => new CtGroupsModule(fakeClient(), raw, fakeLogger())).not.toThrow();

            Object.keys(parsed).forEach(k => delete process.env[k]);
        }
    });

    it("has no apiToken in its credentials", () => {
        process.env.CT_API_TOKEN = "token";
        const mod = new CtGroupsModule(fakeClient(), loadJson(validConfigs[0]), fakeLogger());
        expect((mod as any).config.credentials).not.toHaveProperty("apiToken");
    });

    it("still refuses apiToken and the passphrases in the JSON config", () => {
        const base = loadJson(validConfigs[0]);
        for (const key of ["apiToken", "privateDecryptionKeyPassword", "machineClientKeyPassword"]) {
            const raw = { ...base, credentials: { ...base.credentials, [key]: "x" } };
            expect(() => new CtGroupsModule(fakeClient(), raw, fakeLogger())).toThrow(new RegExp(key));
        }
    });


    it("constructor throws on invalid arguments and accepts valid ones", async () => {
        process.env.CT_GROUPS_PRIVATE_DECRYPTION_KEY_PWD = "pwd";
        process.env.CT_API_TOKEN = "token";
        process.env.CT_GROUPS_MACHINE_CLIENT_KEY_PWD = "mpwd";

        const raw = loadJson(validConfigs[0]);

        expect(() => new CtGroupsModule(null as any, raw, fakeLogger())).toThrow();
        expect(() => new CtGroupsModule(undefined as any, raw, fakeLogger())).toThrow();
        expect(() => new CtGroupsModule("<CLIENT>" as any, raw, fakeLogger())).toThrow();
        expect(() => new CtGroupsModule(fakeClient(), "" as any, fakeLogger())).toThrow();
        expect(() => new CtGroupsModule(fakeClient(), " " as any, fakeLogger())).toThrow();
        expect(() => new CtGroupsModule(fakeClient(), null as any, fakeLogger())).toThrow();
        expect(() => new CtGroupsModule(fakeClient(), undefined as any, fakeLogger())).toThrow();
        expect(() => new CtGroupsModule(fakeClient(), raw, null as any)).toThrow();
        expect(() => new CtGroupsModule(fakeClient(), raw, undefined as any)).toThrow();
        expect(() => new CtGroupsModule(fakeClient(), raw, "<LOGGER>" as any)).toThrow();
    });

    function setEnv() {
        process.env.CT_GROUPS_PRIVATE_DECRYPTION_KEY_PWD = "pwd";
        process.env.CT_API_TOKEN = "token";
        process.env.CT_GROUPS_MACHINE_CLIENT_KEY_PWD = "mpwd";
    }

    it("normalizes backendUrl by removing trailing slashes", () => {
        setEnv();
        const raw = { ...loadJson(validConfigs[0]) };
        raw.credentials = { ...raw.credentials, backendUrl: "https://pass.example.org/backend//" };
        const mod = new CtGroupsModule(fakeClient(), raw, fakeLogger());
        expect((mod as any).config.credentials.backendUrl).toBe("https://pass.example.org/backend");
    });

    it("trims whitespace around backendUrl", () => {
        setEnv();
        const raw = { ...loadJson(validConfigs[0]) };
        raw.credentials = { ...raw.credentials, backendUrl: "  https://pass.example.org/  " };
        const mod = new CtGroupsModule(fakeClient(), raw, fakeLogger());
        expect((mod as any).config.credentials.backendUrl).toBe("https://pass.example.org");
    });

    it("defaults machineClientId to ct-radius", () => {
        setEnv();
        const raw = { ...loadJson(validConfigs[0]) };
        const { machineClientId, ...creds } = raw.credentials;
        raw.credentials = creds;
        expect((new CtGroupsModule(fakeClient(), raw, fakeLogger()) as any).config.credentials.machineClientId).toBe("ct-radius");
    });

    it("refuses to start when TLS certificate checks are disabled", () => {
        setEnv();
        process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
        expect(() => new CtGroupsModule(fakeClient(), loadJson(validConfigs[0]), fakeLogger())).toThrow(/NODE_TLS_REJECT_UNAUTHORIZED/);
    });

    it("points to docs/setup.md when backendUrl is missing", () => {
        setEnv();
        const raw = { ...loadJson(validConfigs[0]) };
        const { backendUrl, ...creds } = raw.credentials;
        raw.credentials = creds;
        expect(() => new CtGroupsModule(fakeClient(), raw, fakeLogger())).toThrow(/docs\/setup\.md/);
    });


    it("cacheTimeout present gives a warning, not an error", () => {
        setEnv();
        const logger = fakeLogger();
        const raw = { ...loadJson(validConfigs[0]), cacheTimeout: 60 };
        expect(() => new CtGroupsModule(fakeClient(), raw, logger)).not.toThrow();
        expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("cacheTimeout"));
    });

    it("defaults maxSnapshotAgeSeconds 3600", () => {
        setEnv();
        const { cacheTimeout, unknownNameSeconds, ...raw } = loadJson(validConfigs[0]);
        const cfg = (new CtGroupsModule(fakeClient(), raw, fakeLogger()) as any).config;
        expect(cfg.maxSnapshotAgeSeconds).toBe(3600);
    });

    it("unknownNameSeconds present gives a warning, not an error (no longer used)", () => {
        setEnv();
        const logger = fakeLogger();
        const { cacheTimeout, ...rest } = loadJson(validConfigs[0]);
        const raw = { ...rest, unknownNameSeconds: 900 };
        expect(() => new CtGroupsModule(fakeClient(), raw, logger)).not.toThrow();
        expect(logger.warn).toHaveBeenCalledWith("ct-groups: 'unknownNameSeconds' is no longer used and can be removed from the config");
    });
});
