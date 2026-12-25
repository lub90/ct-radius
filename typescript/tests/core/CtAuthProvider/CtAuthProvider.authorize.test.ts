import { describe, it, expect, beforeEach, vi } from "vitest";
import { createHash } from "node:crypto";
import pino from "pino";
import { CtAuthProvider } from "../../../src/core/CtAuthProvider.js";
import { Config } from "../../../src/core/Config.js";
import { moduleRegistry } from "../../../src/core/ModuleRegistry.js";
import { ChallengeResponse, RejectResponse } from "../../../src/types/RadiusResponse.js";

// ----------------------
// Mocks
// ----------------------
vi.mock("../../../src/core/Config.js", () => ({
    Config: vi.fn()
}));

vi.mock("../../../src/core/ModuleRegistry.js", () => ({
    moduleRegistry: {}
}));

vi.mock("../../../src/core/churchtoolsSetup.js", () => {
  const mockChurchtoolsClientInstance = {
    __isMockChurchToolsClient: true,
  };

  return {
    createChurchToolsClient: vi.fn().mockImplementation(function () {
      return mockChurchtoolsClientInstance;
    }),
  };
});


vi.mock("../../../src/core/cache/LoginRefreshLimits.js", () => ({ startLoginBudget: vi.fn() }));
import { startLoginBudget } from "../../../src/core/cache/LoginRefreshLimits.js";


const fakeLogger = pino({ level: "silent" });

// Helper: create provider with injected config + modules
function createProviderWithModules(moduleFactories, extra = {}) {
    (Config as any).mockImplementation(function () {
        return {
            get: vi.fn().mockReturnValue({
                allowRequestedVlan: false,
                vlanSeparator: "#",
                ...extra,
                modules: Object.keys(moduleFactories),
                backendConfig: {
                    serverUrl: "https://example.com",
                    apiToken: "test-token"
                }
            })
        };
    });

    Object.keys(moduleFactories).forEach(name => {
        moduleRegistry[name] = moduleFactories[name];
    });

    return new CtAuthProvider("config.json", undefined, fakeLogger);
}

describe("CtAuthProvider.authorize", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        Object.keys(moduleRegistry).forEach(k => delete moduleRegistry[k]);
    });

    // ------------------------------------------------------------
    // 1. One module → must be called
    // ------------------------------------------------------------
    it("starts the login's 6 s refresh budget before asking the modules (item 1b)", async () => {
        const mod = { authorize: vi.fn(async () => {
            expect(startLoginBudget).toHaveBeenCalledWith(6000);
            return null;
        }) };
        const provider = createProviderWithModules({ A: () => mod });
        await provider.authorize("alice");
        expect(mod.authorize).toHaveBeenCalledTimes(1);
    });

    it("calls the only module once", async () => {
        const mod = { authorize: vi.fn().mockResolvedValue(null) };

        const provider = createProviderWithModules({ A: () => mod });

        await provider.authorize("alice");

        expect(mod.authorize).toHaveBeenCalledTimes(1);
    });

    // ------------------------------------------------------------
    // 2. Two modules → test all branches
    // ------------------------------------------------------------
    it("two modules: first returns RejectResponse → second not called", async () => {
        const reject = new RejectResponse();

        const modA = { authorize: vi.fn().mockResolvedValue(reject) };
        const modB = { authorize: vi.fn().mockResolvedValue(null) };

        const provider = createProviderWithModules({
            A: () => modA,
            B: () => modB
        });

        const result = await provider.authorize("alice");

        expect(result).toBe(reject);
        expect(modA.authorize).toHaveBeenCalledTimes(1);
        expect(modB.authorize).not.toHaveBeenCalled();
    });

    it("two modules: first returns null → second called and returns RejectResponse", async () => {
        const reject = new RejectResponse();

        const modA = { authorize: vi.fn().mockResolvedValue(null) };
        const modB = { authorize: vi.fn().mockResolvedValue(reject) };

        const provider = createProviderWithModules({
            A: () => modA,
            B: () => modB
        });

        const result = await provider.authorize("alice");

        expect(result).toBe(reject);
        expect(modA.authorize).toHaveBeenCalledTimes(1);
        expect(modB.authorize).toHaveBeenCalledTimes(1);
    });

    it("two modules: both return null → final RejectResponse returned", async () => {
        const modA = { authorize: vi.fn().mockResolvedValue(null) };
        const modB = { authorize: vi.fn().mockResolvedValue(null) };

        const provider = createProviderWithModules({
            A: () => modA,
            B: () => modB
        });

        const result = await provider.authorize("alice");

        expect(result).toBeInstanceOf(RejectResponse);

        expect(String(result)).toMatch(/^Auth-Type := Reject\nCt-Rejected := 1\nCt-Account := "[0-9a-f]{64}"$/);
        expect(modA.authorize).toHaveBeenCalledTimes(1);
        expect(modB.authorize).toHaveBeenCalledTimes(1);
    });

    // ------------------------------------------------------------
    // 3. Five modules → short-circuiting + fallback
    // ------------------------------------------------------------
    it("five modules: stops early when one returns a response", async () => {
        const reject = new RejectResponse();

        const mods = [
            { authorize: vi.fn().mockResolvedValue(null) },
            { authorize: vi.fn().mockResolvedValue(null) },
            { authorize: vi.fn().mockResolvedValue(reject) }, // stop here
            { authorize: vi.fn().mockResolvedValue(null) },
            { authorize: vi.fn().mockResolvedValue(null) }
        ];

        const provider = createProviderWithModules({
            A: () => mods[0],
            B: () => mods[1],
            C: () => mods[2],
            D: () => mods[3],
            E: () => mods[4]
        });

        const result = await provider.authorize("alice");

        expect(result).toBe(reject);

        expect(mods[0].authorize).toHaveBeenCalledTimes(1);
        expect(mods[1].authorize).toHaveBeenCalledTimes(1);
        expect(mods[2].authorize).toHaveBeenCalledTimes(1);
        expect(mods[3].authorize).not.toHaveBeenCalled();
        expect(mods[4].authorize).not.toHaveBeenCalled();
    });

    it("five modules: none return → final RejectResponse returned", async () => {
        const mods = Array.from({ length: 5 }, () => ({
            authorize: vi.fn().mockResolvedValue(null)
        }));

        const provider = createProviderWithModules({
            A: () => mods[0],
            B: () => mods[1],
            C: () => mods[2],
            D: () => mods[3],
            E: () => mods[4]
        });

        const result = await provider.authorize("alice");

        expect(result).toBeInstanceOf(RejectResponse);

        expect(String(result)).toMatch(/^Auth-Type := Reject\nCt-Rejected := 1\nCt-Account := "[0-9a-f]{64}"$/);
        mods.forEach(mod => {
            expect(mod.authorize).toHaveBeenCalledTimes(1);
        });
    });

    // ------------------------------------------------------------
    // 4. Invalid return type → must throw
    // ------------------------------------------------------------
    it("throws if a module returns an invalid object", async () => {
        const modA = { authorize: vi.fn().mockResolvedValue({ foo: "bar" }) };

        const provider = createProviderWithModules({
            A: () => modA
        });

        await expect(provider.authorize("alice"))
            .rejects
            .toBeInstanceOf(Error);
    });

    // ------------------------------------------------------------
    // 5. Each module authorize() called at most once
    // ------------------------------------------------------------
    it("each module authorize() is called at most once", async () => {
        const mods = [
            { authorize: vi.fn().mockResolvedValue(null) },
            { authorize: vi.fn().mockResolvedValue(null) },
            { authorize: vi.fn().mockResolvedValue(null) }
        ];

        const provider = createProviderWithModules({
            A: () => mods[0],
            B: () => mods[1],
            C: () => mods[2]
        });

        await provider.authorize("alice");

        mods.forEach(mod => {
            expect(mod.authorize).toHaveBeenCalledTimes(1);
        });
    });


    // ------------------------------------------------------------
    // 6. Config with no modules → always RejectResponse
    // ------------------------------------------------------------
    it("returns RejectResponse when config has no modules", async () => {
        (Config as any).mockImplementation(function () {
            return {
                get: vi.fn().mockReturnValue({
                    allowRequestedVlan: false,
                    modules: [], // no modules at all
                    backendConfig: { serverUrl: "https://example.com", apiToken: "t" }
                })
            };
        });

        const provider = new CtAuthProvider("config.json", undefined, fakeLogger);

        const result = await provider.authorize("alice");

        expect(result).toBeInstanceOf(RejectResponse);

        expect(String(result)).toMatch(/^Auth-Type := Reject\nCt-Rejected := 1\nCt-Account := "[0-9a-f]{64}"$/);
    });


    // ------------------------------------------------------------
    // 7. Errors thrown by modules must propagate
    // ------------------------------------------------------------
    it("propagates errors thrown by modules", async () => {
        const error = new Error("Module failure");

        const modA = { authorize: vi.fn().mockRejectedValue(error) };
        const modB = { authorize: vi.fn().mockResolvedValue(null) };

        const provider = createProviderWithModules({
            A: () => modA,
            B: () => modB
        });

        await expect(provider.authorize("alice"))
            .rejects
            .toBe(error);

        expect(modA.authorize).toHaveBeenCalledTimes(1);
        expect(modB.authorize).not.toHaveBeenCalled();
    });


    // ------------------------------------------------------------
    // 8. Module order is preserved
    // ------------------------------------------------------------
    it("calls modules in the correct order", async () => {
        const callOrder = [];

        const modA = {
            authorize: vi.fn().mockImplementation(async () => {
                callOrder.push("A");
                return null;
            })
        };

        const modB = {
            authorize: vi.fn().mockImplementation(async () => {
                callOrder.push("B");
                return null;
            })
        };

        const modC = {
            authorize: vi.fn().mockImplementation(async () => {
                callOrder.push("C");
                return new RejectResponse();
            })
        };

        const provider = createProviderWithModules({
            A: () => modA,
            B: () => modB,
            C: () => modC
        });

        await provider.authorize("alice");

        expect(callOrder).toEqual(["A", "B", "C"]);
    });



    it.each([[14400, ["Ct-Session-Timeout := 14400"]], [0, []]])("limits an accepted session to sessionTimeoutSeconds (%i)", async (sessionTimeoutSeconds, lines) => {
        const mod = { authorize: vi.fn(async () => new ChallengeResponse("GoodPass123!")) };
        const provider = createProviderWithModules({ A: () => mod }, { sessionTimeoutSeconds });
        expect(String(await provider.authorize("john")).split("\n").slice(1, -1)).toEqual(lines);
    });

    // FreeRADIUS counts failed logins per Ct-Account: every spelling ct-radius reads as one user has to give one value,
    // and for a plain name the one FreeRADIUS computes itself (%{sha256:%{tolower:%{User-Name}}}).
    it("names the account the same for every spelling of a username", async () => {
        const provider = createProviderWithModules(
            { A: () => ({ authorize: vi.fn(async () => new ChallengeResponse("GoodPass123!")) }) },
            { allowRequestedVlan: true }
        );
        const account = async (name: string) => String(await provider.authorize(name)).split("\n").at(-1);
        const expected = `Ct-Account := "${createHash("sha256").update("john").digest("hex")}"`;
        for (const name of ["john", "John", "JOHN", "\tjohn", "john#40", "john#040", "john#0x28", "john#4e1", "john\t#40"]) {
            expect(await account(name), JSON.stringify(name)).toBe(expected);
        }
        expect(await account("johnny")).not.toBe(expected);
    });

    it("marks a module's reject as a decision about the name", async () => {
        const provider = createProviderWithModules({ A: () => ({ authorize: vi.fn(async () => new RejectResponse()) }) });
        const account = createHash("sha256").update("john").digest("hex");
        expect(String(await provider.authorize("john"))).toBe(`Auth-Type := Reject\nCt-Rejected := 1\nCt-Account := "${account}"`);
    });

    it("sessionTimeoutSeconds isn't taken for an unlisted module block", () => {
        const warn = vi.spyOn(fakeLogger, "warn");
        createProviderWithModules({ A: () => ({ authorize: vi.fn() }) }, { sessionTimeoutSeconds: 14400 });
        expect(warn).not.toHaveBeenCalled();
        warn.mockRestore();
    });
});
