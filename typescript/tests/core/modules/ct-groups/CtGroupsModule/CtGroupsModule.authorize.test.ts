import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from "vitest";
import { ChallengeResponse, RejectResponse } from "../../../../../src/types/RadiusResponse";
import { CtGroupsModule } from "../../../../../src/core/modules/ct-groups/CtGroupsModule";
import { tmpdir } from "os";
import { join } from "path";
import { randomUUID } from "crypto";
import crypto from "crypto";
import fs from "fs";
import path from "path";

/** A JSON fixture, parsed fresh on every call (a shared require() cache would let one test's change leak into the next). */
function loadJson(p: string) {
    return JSON.parse(fs.readFileSync(path.resolve(__dirname, p), "utf8"));
}


const tempDirs: string[] = [];
function makeTempCachePath() {
    const dir = fs.mkdtempSync(join(tmpdir(), "ct-cache-"));
    tempDirs.push(dir);
    return join(dir, `${randomUUID()}.sqlite`);
}

afterAll(() => {
    for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
});

function fakeClient() { return {} as any; }
function fakeLogger() { return { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as any; }

describe("CtGroupsModule.authorize - unit tests with mocked services", () => {

    beforeEach(() => {
        // Ensure envs required by constructor are set
        process.env.CT_GROUPS_PRIVATE_DECRYPTION_KEY_PWD = "pwd";
        process.env.CT_GROUPS_MACHINE_CLIENT_KEY_PWD = "mpwd";
        process.env.CT_API_TOKEN = "token";
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it("builds the password service from the backend config", async () => {
        const keys = path.resolve(__dirname, "..", "fixtures", "keys");
        const read = (f: string) => fs.readFileSync(path.join(keys, f), "utf8").trim();
        process.env.CT_GROUPS_PRIVATE_DECRYPTION_KEY_PWD = read("privateKey1Passphrase");
        process.env.CT_GROUPS_MACHINE_CLIENT_KEY_PWD = read("machineKey1Passphrase");

        const base = loadJson("../authorize-fixtures/fullyDefined/config.json");
        const cfg = {
            ...base,
            pathToCacheFile: makeTempCachePath(),
            credentials: {
                ...base.credentials,
                pathToPrivateDecryptionKey: path.join(keys, "privateKey1Encrypted.pem"),
                pathToMachineClientKey: path.join(keys, "machineKey1Encrypted.pem"),
            },
        };

        const cipher = crypto.publicEncrypt(
            { key: fs.readFileSync(path.join(keys, "publicKey1.pem"), "utf8"), oaepHash: "sha256", padding: crypto.constants.RSA_PKCS1_OAEP_PADDING },
            Buffer.from("Test1234!pass", "utf8")
        ).toString("base64");
        const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ secondaryPwd: cipher }), { status: 200, headers: { "content-type": "application/json" } }));
        vi.stubGlobal("fetch", fetchMock);

        const mod = new CtGroupsModule(fakeClient(), cfg, fakeLogger());
        vi.spyOn(mod as any, "getDirectory").mockResolvedValue({ lookup: vi.fn().mockResolvedValue({ username: "ida", id: 42, groups: [1] }) } as any);

        const res: any = await mod.authorize({ username: "ida" } as any);
        expect(res).toBeInstanceOf(ChallengeResponse);
        expect(res.cleartextPassword).toBe("Test1234!pass");
        expect(String(res)).toBe(["Cleartext-Password := \"Test1234!pass\"", "Ct-Tunnel-Type := 13", "Ct-Tunnel-Medium-Type := 6", "Ct-Tunnel-Private-Group-Id := 10"].join("\n"));
        expect(String(fetchMock.mock.calls[0][0])).toMatch(/\/v1\/entries\/42$/);
    });

    describe("passphrases are checked at the first member login", () => {
        const base = loadJson("../authorize-fixtures/fullyDefined/config.json");
        const member = { username: "ida", id: 42, groups: [1] };

        function moduleWithMember(user: unknown) {
            const mod = new CtGroupsModule(fakeClient(), { ...base, pathToCacheFile: makeTempCachePath() }, fakeLogger());
            vi.spyOn(mod as any, "getDirectory").mockResolvedValue({ lookup: vi.fn().mockResolvedValue(user) } as any);
            return mod;
        }

        it("a member login without both passphrases fails naming both variables", async () => {
            delete process.env.CT_GROUPS_PRIVATE_DECRYPTION_KEY_PWD;
            delete process.env.CT_GROUPS_MACHINE_CLIENT_KEY_PWD;
            await expect(moduleWithMember(member).authorize({ username: "ida" } as any)).rejects.toThrow(
                "ct-groups: CT_GROUPS_PRIVATE_DECRYPTION_KEY_PWD and CT_GROUPS_MACHINE_CLIENT_KEY_PWD must be set for member logins"
            );
        });

        it("names only the missing passphrase", async () => {
            delete process.env.CT_GROUPS_MACHINE_CLIENT_KEY_PWD;
            await expect(moduleWithMember(member).authorize({ username: "ida" } as any)).rejects.toThrow(
                "ct-groups: CT_GROUPS_MACHINE_CLIENT_KEY_PWD must be set for member logins"
            );
            process.env.CT_GROUPS_MACHINE_CLIENT_KEY_PWD = "mpwd";
            delete process.env.CT_GROUPS_PRIVATE_DECRYPTION_KEY_PWD;
            await expect(moduleWithMember(member).authorize({ username: "ida" } as any)).rejects.toThrow(
                "ct-groups: CT_GROUPS_PRIVATE_DECRYPTION_KEY_PWD must be set for member logins"
            );
        });

        it("an empty passphrase counts as missing", async () => {
            process.env.CT_GROUPS_PRIVATE_DECRYPTION_KEY_PWD = "";
            await expect(moduleWithMember(member).authorize({ username: "ida" } as any)).rejects.toThrow(
                "ct-groups: CT_GROUPS_PRIVATE_DECRYPTION_KEY_PWD must be set for member logins"
            );
        });

        it("an unknown name without passphrases falls through to the next module", async () => {
            delete process.env.CT_GROUPS_PRIVATE_DECRYPTION_KEY_PWD;
            delete process.env.CT_GROUPS_MACHINE_CLIENT_KEY_PWD;
            expect(await moduleWithMember(undefined).authorize({ username: "guest-x" } as any)).toBeNull();
        });
    });

    describe("fullyDefined config", () => {
        const cfg = loadJson("../authorize-fixtures/fullyDefined/config.json");
        cfg.pathToCacheFile = makeTempCachePath();

        it("returns null for unknown user (directory.lookup returns undefined)", async () => {
            const req = { username: "alice", requestedVlanId: undefined } as any;

            const mod = new CtGroupsModule(fakeClient(), cfg, fakeLogger());

            const userdata = { lookup: vi.fn().mockResolvedValue(undefined) };
            const spyUD = vi.spyOn(mod as any, "getDirectory").mockResolvedValue(userdata as any);
            const spyPwd = vi.spyOn(mod as any, "getPasswordService").mockResolvedValue({ getCleartextPwd: vi.fn() } as any);

            const res = await mod.authorize(req);
            expect(res).toBeNull();
            expect(userdata.lookup).toHaveBeenCalledWith("alice");
            expect(spyUD).toHaveBeenCalledTimes(1);
            expect(spyPwd).not.toHaveBeenCalled();
        });

        it("rejects when user has no wifi access", async () => {
            const req = { username: "bob" } as any;

            const user = { username: "bob", id: 2, groups: [99] };

            const mod = new CtGroupsModule(fakeClient(), cfg, fakeLogger());
            const userdata = { lookup: vi.fn().mockResolvedValue(user) };
            const spyUD = vi.spyOn(mod as any, "getDirectory").mockResolvedValue(userdata as any);
            const spyPwd = vi.spyOn(mod as any, "getPasswordService").mockResolvedValue({ getCleartextPwd: vi.fn() } as any);

            const res = await mod.authorize(req);
            expect(res).toBeInstanceOf(RejectResponse);
            expect(String(res)).toBe("Auth-Type := Reject");
            expect(userdata.lookup).toHaveBeenCalledWith("bob");
            expect(spyUD).toHaveBeenCalledTimes(1);
            expect(spyPwd).not.toHaveBeenCalled();
        });

        it("rejects when password service returns no password", async () => {
            const req = { username: "charlie" } as any;
            const user = { username: "charlie", id: 3, groups: [1] };

            const mod = new CtGroupsModule(fakeClient(), cfg, fakeLogger());
            const userdata = { lookup: vi.fn().mockResolvedValue(user) };
            const pwd = { getCleartextPwd: vi.fn().mockResolvedValue(undefined) };

            vi.spyOn(mod as any, "getDirectory").mockResolvedValue(userdata as any);
            const spyPwd = vi.spyOn(mod as any, "getPasswordService").mockResolvedValue(pwd as any);

            const res = await mod.authorize(req);
            expect(res).toBeInstanceOf(RejectResponse);
            expect(String(res)).toBe("Auth-Type := Reject");
            expect(userdata.lookup).toHaveBeenCalledWith("charlie");
            expect(spyPwd).toHaveBeenCalledTimes(1);
            expect(pwd.getCleartextPwd).toHaveBeenCalledWith(3);
        });

        it("honors requested VLAN when allowed and denies when not allowed", async () => {
            const mod = new CtGroupsModule(fakeClient(), cfg, fakeLogger());

            const user = { username: "gina", id: 7, groups: [3] };
            const userdata = { lookup: vi.fn().mockResolvedValue(user) };
            const pwd = { getCleartextPwd: vi.fn().mockResolvedValue("pwd") };

            vi.spyOn(mod as any, "getDirectory").mockResolvedValue(userdata as any);
            vi.spyOn(mod as any, "getPasswordService").mockResolvedValue(pwd as any);

            // allowed via assignmentsIfRequested (group 3 -> vlan 30)
            const allowedReq = { username: "gina", requestedVlanId: 30 } as any;
            const resAllowed = await mod.authorize(allowedReq);

            expect(resAllowed).toBeInstanceOf(ChallengeResponse);
            const crAllowed: any = resAllowed;
            expect(crAllowed.vlan?.tunnelPrivateGroupId).toBe(30);
            expect(String(crAllowed)).toBe(['Cleartext-Password := "pwd"', "Ct-Tunnel-Type := 13", "Ct-Tunnel-Medium-Type := 6", "Ct-Tunnel-Private-Group-Id := 30"].join("\n"));
            expect(crAllowed.vlan?.tunnelType).toBe(13);
            expect(crAllowed.vlan?.tunnelMediumType).toBe(6);
            expect(userdata.lookup).toHaveBeenCalledWith("gina");
            expect(pwd.getCleartextPwd).toHaveBeenCalledWith(7);

            // denied requested VLAN
            const deniedReq = { username: "gina", requestedVlanId: 999 } as any;
            const resDenied = await mod.authorize(deniedReq);

            expect(resDenied).toBeInstanceOf(RejectResponse);

            expect(String(resDenied)).toBe("Auth-Type := Reject");
        });

        it("calls underlying services with correct args and propagates errors", async () => {
            const req = { username: "hank" } as any;
            const user = { username: "hank", id: 8, groups: [1] };

            const mod = new CtGroupsModule(fakeClient(), cfg, fakeLogger());

            const userdata = { lookup: vi.fn().mockResolvedValue(user) };
            const pwd = { getCleartextPwd: vi.fn().mockResolvedValue("pwd") };

            const spyUD = vi.spyOn(mod as any, "getDirectory").mockResolvedValue(userdata as any);
            const spyPwd = vi.spyOn(mod as any, "getPasswordService").mockResolvedValue(pwd as any);

            await mod.authorize(req);
            expect(userdata.lookup).toHaveBeenCalledWith("hank");
            expect(pwd.getCleartextPwd).toHaveBeenCalledWith(8);

            // propagate errors from userdata
            spyUD.mockResolvedValue({ lookup: vi.fn().mockRejectedValue(new Error("boom")) } as any);
            await expect(mod.authorize(req)).rejects.toThrow("boom");

            // propagate errors from password service
            spyUD.mockResolvedValue(userdata as any);
            spyPwd.mockResolvedValue({ getCleartextPwd: vi.fn().mockRejectedValue(new Error("pwfail")) } as any);
            await expect(mod.authorize(req)).rejects.toThrow("pwfail");
        });

        it("validate input for authorize and returns null for unknown users", async () => {
            const invalids: any[] = ["", "   ", undefined, null];
            for (const v of invalids) {
                const mod = new CtGroupsModule(fakeClient(), cfg, fakeLogger());
                await expect(mod.authorize({ username: v })).rejects.toThrow();
            }

            // unknown user -> null
            const mod2 = new CtGroupsModule(fakeClient(), cfg, fakeLogger());
            vi.spyOn(mod2 as any, "getDirectory").mockResolvedValue({ lookup: vi.fn().mockResolvedValue(undefined) });
            const res = await mod2.authorize({ username: "noone" } as any);
            expect(res).toBeNull();
        });
    });

    describe("noVlanMapping config", () => {
        const cfg = loadJson("../authorize-fixtures/noVlanMapping/config.json");
        cfg.pathToCacheFile = makeTempCachePath();

        it("returns ChallengeResponse without VLAN when no VLAN assigned and none requested", async () => {
            const req = { username: "dave" } as any;
            const user = { username: "dave", id: 4, groups: [1] };

            const mod = new CtGroupsModule(fakeClient(), cfg, fakeLogger());

            const userdata = { lookup: vi.fn().mockResolvedValue(user) };
            const pwd = { getCleartextPwd: vi.fn().mockResolvedValue("secret") };

            vi.spyOn(mod as any, "getDirectory").mockResolvedValue(userdata as any);
            vi.spyOn(mod as any, "getPasswordService").mockResolvedValue(pwd as any);

            const res = await mod.authorize(req);

            expect(res).toBeInstanceOf(ChallengeResponse);
            const cr: any = res;
            expect(cr.cleartextPassword).toBe("secret");
            expect(cr.vlan).toBeUndefined();
            expect(String(cr)).toBe('Cleartext-Password := "secret"');
            expect(userdata.lookup).toHaveBeenCalledWith("dave");
            expect(pwd.getCleartextPwd).toHaveBeenCalledWith(4);
        });

        it("rejects when a VLAN id is requested but no mapping exists", async () => {
            const req = { username: "dave", requestedVlanId: 123 } as any;
            const user = { username: "dave", id: 4, groups: [1] };

            const mod = new CtGroupsModule(fakeClient(), cfg, fakeLogger());

            vi.spyOn(mod as any, "getDirectory").mockResolvedValue({ lookup: vi.fn().mockResolvedValue(user) } as any);
            vi.spyOn(mod as any, "getPasswordService").mockResolvedValue({ getCleartextPwd: vi.fn().mockResolvedValue("secret") } as any);

            const res = await mod.authorize(req);
            expect(res).toBeInstanceOf(RejectResponse);
            expect(String(res)).toBe("Auth-Type := Reject");
        });
    });

    describe("VLAN 0", () => {
        const base = loadJson("../authorize-fixtures/fullyDefined/config.json");

        async function run(vlanMapping: any, req: any, groups: number[]) {
            const cfg = { ...base, pathToCacheFile: makeTempCachePath(), vlanMapping };
            const mod = new CtGroupsModule(fakeClient(), cfg, fakeLogger());
            const userdata = { lookup: vi.fn().mockResolvedValue({ username: req.username, id: 9, groups }) };
            const pwd = { getCleartextPwd: vi.fn().mockResolvedValue("Test1234!pass") };
            vi.spyOn(mod as any, "getDirectory").mockResolvedValue(userdata as any);
            vi.spyOn(mod as any, "getPasswordService").mockResolvedValue(pwd as any);
            return mod.authorize(req) as any;
        }

        it("defaultVlan 0 is assigned", async () => {
            const res = await run({ defaultVlan: 0 }, { username: "zed" }, [1]);
            expect(res).toBeInstanceOf(ChallengeResponse);
            expect(res.vlan?.tunnelPrivateGroupId).toBe(0);
            expect(res.toString()).toContain("Ct-Tunnel-Private-Group-Id := 0");
            expect(String(res)).toBe(['Cleartext-Password := "Test1234!pass"', "Ct-Tunnel-Type := 13", "Ct-Tunnel-Medium-Type := 6", "Ct-Tunnel-Private-Group-Id := 0"].join("\n"));
        });

        it("assignment to VLAN 0 is assigned", async () => {
            const res = await run({ assignments: [{ group: 2, vlan: 0 }] }, { username: "zed" }, [2]);
            expect(res).toBeInstanceOf(ChallengeResponse);
            expect(res.vlan?.tunnelPrivateGroupId).toBe(0);
            expect(res.toString()).toContain("Ct-Tunnel-Private-Group-Id := 0");
            expect(String(res)).toBe(['Cleartext-Password := "Test1234!pass"', "Ct-Tunnel-Type := 13", "Ct-Tunnel-Medium-Type := 6", "Ct-Tunnel-Private-Group-Id := 0"].join("\n"));
        });

        it("requested VLAN 0 is honored", async () => {
            const res = await run({ assignments: [{ group: 2, vlan: 0 }] }, { username: "zed", requestedVlanId: 0 }, [2]);
            expect(res).toBeInstanceOf(ChallengeResponse);
            expect(res.vlan?.tunnelPrivateGroupId).toBe(0);
            expect(res.toString()).toContain("Ct-Tunnel-Private-Group-Id := 0");
            expect(String(res)).toBe(['Cleartext-Password := "Test1234!pass"', "Ct-Tunnel-Type := 13", "Ct-Tunnel-Medium-Type := 6", "Ct-Tunnel-Private-Group-Id := 0"].join("\n"));
        });
    });

    describe("defaultOnly config", () => {
        const cfg = loadJson("../authorize-fixtures/defaultOnly/config.json");
        cfg.pathToCacheFile = makeTempCachePath();

        it("assigns default VLAN when configured and none requested", async () => {
            const req = { username: "erin" } as any;
            const user = { username: "erin", id: 5, groups: [1] };

            const mod = new CtGroupsModule(fakeClient(), cfg, fakeLogger());

            const userdata = { lookup: vi.fn().mockResolvedValue(user) };
            const pwd = { getCleartextPwd: vi.fn().mockResolvedValue("pwd") };

            vi.spyOn(mod as any, "getDirectory").mockResolvedValue(userdata as any);
            vi.spyOn(mod as any, "getPasswordService").mockResolvedValue(pwd as any);

            const res = await mod.authorize(req);

            expect(res).toBeInstanceOf(ChallengeResponse);
            const cr: any = res;
            expect(cr.vlan?.tunnelPrivateGroupId).toBe(10);
            expect(String(cr)).toBe(['Cleartext-Password := "pwd"', "Ct-Tunnel-Type := 13", "Ct-Tunnel-Medium-Type := 6", "Ct-Tunnel-Private-Group-Id := 10"].join("\n"));
            expect(cr.vlan?.tunnelType).toBe(13);
            expect(cr.vlan?.tunnelMediumType).toBe(6);
            expect(userdata.lookup).toHaveBeenCalledWith("erin");
            expect(pwd.getCleartextPwd).toHaveBeenCalledWith(5);
        });

        it("rejects requested VLAN that does not match the default VLAN", async () => {
            const req = { username: "erin", requestedVlanId: 999 } as any;
            const user = { username: "erin", id: 5, groups: [1] };

            const mod = new CtGroupsModule(fakeClient(), cfg, fakeLogger());

            vi.spyOn(mod as any, "getDirectory").mockResolvedValue({ lookup: vi.fn().mockResolvedValue(user) } as any);
            vi.spyOn(mod as any, "getPasswordService").mockResolvedValue({ getCleartextPwd: vi.fn().mockResolvedValue("pwd") } as any);

            const res = await mod.authorize(req);
            expect(res).toBeInstanceOf(RejectResponse);
            expect(String(res)).toBe("Auth-Type := Reject");
        });

        it("accepts requested VLAN that matches the default VLAN", async () => {
            const req = { username: "erin", requestedVlanId: 10 } as any;
            const user = { username: "erin", id: 5, groups: [1] };

            const mod = new CtGroupsModule(fakeClient(), cfg, fakeLogger());

            const userdata = { lookup: vi.fn().mockResolvedValue(user) };
            const pwd = { getCleartextPwd: vi.fn().mockResolvedValue("pwd") };

            vi.spyOn(mod as any, "getDirectory").mockResolvedValue(userdata as any);
            vi.spyOn(mod as any, "getPasswordService").mockResolvedValue(pwd as any);

            const res = await mod.authorize(req);
            expect(res).toBeInstanceOf(ChallengeResponse);
            const cr: any = res;
            expect(cr.vlan?.tunnelPrivateGroupId).toBe(10);
            expect(String(cr)).toBe(['Cleartext-Password := "pwd"', "Ct-Tunnel-Type := 13", "Ct-Tunnel-Medium-Type := 6", "Ct-Tunnel-Private-Group-Id := 10"].join("\n"));
            expect(cr.vlan?.tunnelType).toBe(13);
            expect(cr.vlan?.tunnelMediumType).toBe(6);
        });
    });

    describe("onlyAssignment config", () => {
        const cfg = loadJson("../authorize-fixtures/onlyAssignment/config.json");
        cfg.pathToCacheFile = makeTempCachePath();

        it("assigns VLAN from assignment when applicable", async () => {
            const req = { username: "frank" } as any;
            const user = { username: "frank", id: 6, groups: [1, 2] };

            const mod = new CtGroupsModule(fakeClient(), cfg, fakeLogger());

            const userdata = { lookup: vi.fn().mockResolvedValue(user) };
            const pwd = { getCleartextPwd: vi.fn().mockResolvedValue("pwd") };

            vi.spyOn(mod as any, "getDirectory").mockResolvedValue(userdata as any);
            vi.spyOn(mod as any, "getPasswordService").mockResolvedValue(pwd as any);

            const res = await mod.authorize(req);

            expect(res).toBeInstanceOf(ChallengeResponse);
            const cr: any = res;
            expect(cr.vlan?.tunnelPrivateGroupId).toBe(20);
            expect(String(cr)).toBe(['Cleartext-Password := "pwd"', "Ct-Tunnel-Type := 13", "Ct-Tunnel-Medium-Type := 6", "Ct-Tunnel-Private-Group-Id := 20"].join("\n"));
            expect(cr.vlan?.tunnelType).toBe(13);
            expect(cr.vlan?.tunnelMediumType).toBe(6);
            expect(userdata.lookup).toHaveBeenCalledWith("frank");
            expect(pwd.getCleartextPwd).toHaveBeenCalledWith(6);
        });

        it("skips first match and uses later matching assignment when requested VLAN matches", async () => {
            const req = { username: "frank", requestedVlanId: 22 } as any;
            const user = { username: "frank", id: 6, groups: [1, 2, 20] };

            const mod = new CtGroupsModule(fakeClient(), cfg, fakeLogger());

            const userdata = { lookup: vi.fn().mockResolvedValue(user) };
            const pwd = { getCleartextPwd: vi.fn().mockResolvedValue("pwd") };

            vi.spyOn(mod as any, "getDirectory").mockResolvedValue(userdata as any);
            vi.spyOn(mod as any, "getPasswordService").mockResolvedValue(pwd as any);

            const res = await mod.authorize(req);

            expect(res).toBeInstanceOf(ChallengeResponse);
            const cr: any = res;
            expect(cr.vlan?.tunnelPrivateGroupId).toBe(22);
            expect(String(cr)).toBe(['Cleartext-Password := "pwd"', "Ct-Tunnel-Type := 13", "Ct-Tunnel-Medium-Type := 6", "Ct-Tunnel-Private-Group-Id := 22"].join("\n"));
            expect(cr.vlan?.tunnelType).toBe(13);
            expect(cr.vlan?.tunnelMediumType).toBe(6);
        });

        it("rejects when user requests VLAN that he is not assigned to", async () => {
            const req = { username: "frank", requestedVlanId: 22 } as any;
            const user = { username: "frank", id: 6, groups: [1, 2] };

            const mod = new CtGroupsModule(fakeClient(), cfg, fakeLogger());

            vi.spyOn(mod as any, "getDirectory").mockResolvedValue({ lookup: vi.fn().mockResolvedValue(user) } as any);
            vi.spyOn(mod as any, "getPasswordService").mockResolvedValue({ getCleartextPwd: vi.fn().mockResolvedValue("pwd") } as any);

            const res = await mod.authorize(req);
            expect(res).toBeInstanceOf(RejectResponse);
            expect(String(res)).toBe("Auth-Type := Reject");
        });

        it("assigns first matching VLAN when user has multiple matching assignments", async () => {
            const req = { username: "frank" } as any;
            const user = { username: "frank", id: 6, groups: [1, 20, 22] };

            const mod = new CtGroupsModule(fakeClient(), cfg, fakeLogger());

            const userdata = { lookup: vi.fn().mockResolvedValue(user) };
            const pwd = { getCleartextPwd: vi.fn().mockResolvedValue("pwd") };

            vi.spyOn(mod as any, "getDirectory").mockResolvedValue(userdata as any);
            vi.spyOn(mod as any, "getPasswordService").mockResolvedValue(pwd as any);

            const res = await mod.authorize(req);

            expect(res).toBeInstanceOf(ChallengeResponse);
            const cr: any = res;
            expect(cr.vlan?.tunnelPrivateGroupId).toBe(22);
            expect(String(cr)).toBe(['Cleartext-Password := "pwd"', "Ct-Tunnel-Type := 13", "Ct-Tunnel-Medium-Type := 6", "Ct-Tunnel-Private-Group-Id := 22"].join("\n"));
            expect(cr.vlan?.tunnelType).toBe(13);
            expect(cr.vlan?.tunnelMediumType).toBe(6);
        });
    });


    describe("assignmentIfRequested config", () => {
        const cfg = loadJson("../authorize-fixtures/assignmentIfRequested/config.json");
        cfg.pathToCacheFile = makeTempCachePath();

        it("assigns default VLAN if user has wifi access but no assignment match and no request", async () => {
            const req = { username: "test1" } as any;
            const user = { username: "test1", id: 10, groups: [1] };

            const mod = new CtGroupsModule(fakeClient(), cfg, fakeLogger());

            const userdata = { lookup: vi.fn().mockResolvedValue(user) };
            const pwd = { getCleartextPwd: vi.fn().mockResolvedValue("pwd") };

            vi.spyOn(mod as any, "getDirectory").mockResolvedValue(userdata as any);
            vi.spyOn(mod as any, "getPasswordService").mockResolvedValue(pwd as any);

            const res = await mod.authorize(req);

            expect(res).toBeInstanceOf(ChallengeResponse);
            const cr: any = res;
            expect(cr.vlan?.tunnelPrivateGroupId).toBe(10);
            expect(String(cr)).toBe(['Cleartext-Password := "pwd"', "Ct-Tunnel-Type := 13", "Ct-Tunnel-Medium-Type := 6", "Ct-Tunnel-Private-Group-Id := 10"].join("\n"));
            expect(cr.vlan?.tunnelType).toBe(13);
            expect(cr.vlan?.tunnelMediumType).toBe(6);
        });

        it("assigns correct VLAN if user has wifi access, assignment match and no request", async () => {
            const req = { username: "test2" } as any;
            const user = { username: "test2", id: 11, groups: [1, 2] };

            const mod = new CtGroupsModule(fakeClient(), cfg, fakeLogger());

            const userdata = { lookup: vi.fn().mockResolvedValue(user) };
            const pwd = { getCleartextPwd: vi.fn().mockResolvedValue("pwd") };

            vi.spyOn(mod as any, "getDirectory").mockResolvedValue(userdata as any);
            vi.spyOn(mod as any, "getPasswordService").mockResolvedValue(pwd as any);

            const res = await mod.authorize(req);

            expect(res).toBeInstanceOf(ChallengeResponse);
            const cr: any = res;
            expect(cr.vlan?.tunnelPrivateGroupId).toBe(20);
            expect(String(cr)).toBe(['Cleartext-Password := "pwd"', "Ct-Tunnel-Type := 13", "Ct-Tunnel-Medium-Type := 6", "Ct-Tunnel-Private-Group-Id := 20"].join("\n"));
            expect(cr.vlan?.tunnelType).toBe(13);
            expect(cr.vlan?.tunnelMediumType).toBe(6);
        });

        it("assigns default VLAN if user has wifi access, assignmentsIfRequested match but no request", async () => {
            const req = { username: "test3" } as any;
            const user = { username: "test3", id: 12, groups: [1, 3] };

            const mod = new CtGroupsModule(fakeClient(), cfg, fakeLogger());

            const userdata = { lookup: vi.fn().mockResolvedValue(user) };
            const pwd = { getCleartextPwd: vi.fn().mockResolvedValue("pwd") };

            vi.spyOn(mod as any, "getDirectory").mockResolvedValue(userdata as any);
            vi.spyOn(mod as any, "getPasswordService").mockResolvedValue(pwd as any);

            const res = await mod.authorize(req);

            expect(res).toBeInstanceOf(ChallengeResponse);
            const cr: any = res;
            expect(cr.vlan?.tunnelPrivateGroupId).toBe(10);
            expect(String(cr)).toBe(['Cleartext-Password := "pwd"', "Ct-Tunnel-Type := 13", "Ct-Tunnel-Medium-Type := 6", "Ct-Tunnel-Private-Group-Id := 10"].join("\n"));
            expect(cr.vlan?.tunnelType).toBe(13);
            expect(cr.vlan?.tunnelMediumType).toBe(6);
        });

        it("assigns correct VLAN from assignmentsIfRequested when requested and matched", async () => {
            const req = { username: "test4", requestedVlanId: 30 } as any;
            const user = { username: "test4", id: 13, groups: [1, 3] };

            const mod = new CtGroupsModule(fakeClient(), cfg, fakeLogger());

            const userdata = { lookup: vi.fn().mockResolvedValue(user) };
            const pwd = { getCleartextPwd: vi.fn().mockResolvedValue("pwd") };

            vi.spyOn(mod as any, "getDirectory").mockResolvedValue(userdata as any);
            vi.spyOn(mod as any, "getPasswordService").mockResolvedValue(pwd as any);

            const res = await mod.authorize(req);

            expect(res).toBeInstanceOf(ChallengeResponse);
            const cr: any = res;
            expect(cr.vlan?.tunnelPrivateGroupId).toBe(30);
            expect(String(cr)).toBe(['Cleartext-Password := "pwd"', "Ct-Tunnel-Type := 13", "Ct-Tunnel-Medium-Type := 6", "Ct-Tunnel-Private-Group-Id := 30"].join("\n"));
            expect(cr.vlan?.tunnelType).toBe(13);
            expect(cr.vlan?.tunnelMediumType).toBe(6);
        });

        it("rejects if user requests VLAN from assignmentsIfRequested that he is not assigned to", async () => {
            const req = { username: "test5", requestedVlanId: 30 } as any;
            const user = { username: "test5", id: 14, groups: [1, 31] };

            const mod = new CtGroupsModule(fakeClient(), cfg, fakeLogger());

            vi.spyOn(mod as any, "getDirectory").mockResolvedValue({ lookup: vi.fn().mockResolvedValue(user) } as any);
            vi.spyOn(mod as any, "getPasswordService").mockResolvedValue({ getCleartextPwd: vi.fn().mockResolvedValue("pwd") } as any);

            const res = await mod.authorize(req);
            expect(res).toBeInstanceOf(RejectResponse);
            expect(String(res)).toBe("Auth-Type := Reject");
        });

        it("rejects if user has no wifi access even if matching assignmentsIfRequested group", async () => {
            const req = { username: "test6" } as any;
            const user = { username: "test6", id: 15, groups: [3, 99] };

            const mod = new CtGroupsModule(fakeClient(), cfg, fakeLogger());

            vi.spyOn(mod as any, "getDirectory").mockResolvedValue({ lookup: vi.fn().mockResolvedValue(user) } as any);
            vi.spyOn(mod as any, "getPasswordService").mockResolvedValue({ getCleartextPwd: vi.fn().mockResolvedValue("pwd") } as any);

            const res = await mod.authorize(req);
            expect(res).toBeInstanceOf(RejectResponse);
            expect(String(res)).toBe("Auth-Type := Reject");
        });
    });

    describe("assignmentAndDefault config", () => {
        const cfg = loadJson("../authorize-fixtures/assignmentAndDefault/config.json");
        cfg.pathToCacheFile = makeTempCachePath();

        it("assigns first matching assignment VLAN when user has assignment match", async () => {
            const req = { username: "test7" } as any;
            const user = { username: "test7", id: 16, groups: [1, 2] };

            const mod = new CtGroupsModule(fakeClient(), cfg, fakeLogger());

            const userdata = { lookup: vi.fn().mockResolvedValue(user) };
            const pwd = { getCleartextPwd: vi.fn().mockResolvedValue("pwd") };

            vi.spyOn(mod as any, "getDirectory").mockResolvedValue(userdata as any);
            vi.spyOn(mod as any, "getPasswordService").mockResolvedValue(pwd as any);

            const res = await mod.authorize(req);

            expect(res).toBeInstanceOf(ChallengeResponse);
            const cr: any = res;
            expect(cr.vlan?.tunnelPrivateGroupId).toBe(20);
            expect(String(cr)).toBe(['Cleartext-Password := "pwd"', "Ct-Tunnel-Type := 13", "Ct-Tunnel-Medium-Type := 6", "Ct-Tunnel-Private-Group-Id := 20"].join("\n"));
        });

        it("assigns default VLAN when user has no assignment match", async () => {
            const req = { username: "test8" } as any;
            const user = { username: "test8", id: 17, groups: [1] };

            const mod = new CtGroupsModule(fakeClient(), cfg, fakeLogger());

            const userdata = { lookup: vi.fn().mockResolvedValue(user) };
            const pwd = { getCleartextPwd: vi.fn().mockResolvedValue("pwd") };

            vi.spyOn(mod as any, "getDirectory").mockResolvedValue(userdata as any);
            vi.spyOn(mod as any, "getPasswordService").mockResolvedValue(pwd as any);

            const res = await mod.authorize(req);

            expect(res).toBeInstanceOf(ChallengeResponse);
            const cr: any = res;
            expect(cr.vlan?.tunnelPrivateGroupId).toBe(10);
            expect(String(cr)).toBe(['Cleartext-Password := "pwd"', "Ct-Tunnel-Type := 13", "Ct-Tunnel-Medium-Type := 6", "Ct-Tunnel-Private-Group-Id := 10"].join("\n"));
        });

        it("accepts requested VLAN that matches the default VLAN", async () => {
            const req = { username: "test9", requestedVlanId: 10 } as any;
            const user = { username: "test9", id: 18, groups: [1] };

            const mod = new CtGroupsModule(fakeClient(), cfg, fakeLogger());

            const userdata = { lookup: vi.fn().mockResolvedValue(user) };
            const pwd = { getCleartextPwd: vi.fn().mockResolvedValue("pwd") };

            vi.spyOn(mod as any, "getDirectory").mockResolvedValue(userdata as any);
            vi.spyOn(mod as any, "getPasswordService").mockResolvedValue(pwd as any);

            const res = await mod.authorize(req);

            expect(res).toBeInstanceOf(ChallengeResponse);
            const cr: any = res;
            expect(cr.vlan?.tunnelPrivateGroupId).toBe(10);
            expect(String(cr)).toBe(['Cleartext-Password := "pwd"', "Ct-Tunnel-Type := 13", "Ct-Tunnel-Medium-Type := 6", "Ct-Tunnel-Private-Group-Id := 10"].join("\n"));
        });

        it("rejects requested VLAN that does not match any assignment or default", async () => {
            const req = { username: "test10", requestedVlanId: 999 } as any;
            const user = { username: "test10", id: 19, groups: [1] };

            const mod = new CtGroupsModule(fakeClient(), cfg, fakeLogger());

            vi.spyOn(mod as any, "getDirectory").mockResolvedValue({ lookup: vi.fn().mockResolvedValue(user) } as any);
            vi.spyOn(mod as any, "getPasswordService").mockResolvedValue({ getCleartextPwd: vi.fn().mockResolvedValue("pwd") } as any);

            const res = await mod.authorize(req);
            expect(res).toBeInstanceOf(RejectResponse);
            expect(String(res)).toBe("Auth-Type := Reject");
        });
    });

    describe("assignmentIfRequestedOnly config", () => {
        const cfg = loadJson("../authorize-fixtures/assignmentIfRequestedOnly/config.json");
        cfg.pathToCacheFile = makeTempCachePath();

        it("assigns no VLAN and returns ChallengeResponse when no VLAN requested or matched", async () => {
            const req = { username: "test11" } as any;
            const user = { username: "test11", id: 20, groups: [1] };

            const mod = new CtGroupsModule(fakeClient(), cfg, fakeLogger());

            const userdata = { lookup: vi.fn().mockResolvedValue(user) };
            const pwd = { getCleartextPwd: vi.fn().mockResolvedValue("pwd") };

            vi.spyOn(mod as any, "getDirectory").mockResolvedValue(userdata as any);
            vi.spyOn(mod as any, "getPasswordService").mockResolvedValue(pwd as any);

            const res = await mod.authorize(req);

            expect(res).toBeInstanceOf(ChallengeResponse);
            const cr: any = res;
            expect(cr.vlan).toBeUndefined();
            expect(String(cr)).toBe('Cleartext-Password := "pwd"');
        });

        it("assigns correct VLAN when user requests and matches assignmentsIfRequested", async () => {
            const req = { username: "test12", requestedVlanId: 20 } as any;
            const user = { username: "test12", id: 21, groups: [1, 2] };

            const mod = new CtGroupsModule(fakeClient(), cfg, fakeLogger());

            const userdata = { lookup: vi.fn().mockResolvedValue(user) };
            const pwd = { getCleartextPwd: vi.fn().mockResolvedValue("pwd") };

            vi.spyOn(mod as any, "getDirectory").mockResolvedValue(userdata as any);
            vi.spyOn(mod as any, "getPasswordService").mockResolvedValue(pwd as any);

            const res = await mod.authorize(req);

            expect(res).toBeInstanceOf(ChallengeResponse);
            const cr: any = res;
            expect(cr.vlan?.tunnelPrivateGroupId).toBe(20);
            expect(String(cr)).toBe(['Cleartext-Password := "pwd"', "Ct-Tunnel-Type := 13", "Ct-Tunnel-Medium-Type := 6", "Ct-Tunnel-Private-Group-Id := 20"].join("\n"));
        });

        it("rejects when user requests VLAN but does not have matching assignmentsIfRequested group", async () => {
            const req = { username: "test13", requestedVlanId: 20 } as any;
            const user = { username: "test13", id: 22, groups: [1] };

            const mod = new CtGroupsModule(fakeClient(), cfg, fakeLogger());

            vi.spyOn(mod as any, "getDirectory").mockResolvedValue({ lookup: vi.fn().mockResolvedValue(user) } as any);
            vi.spyOn(mod as any, "getPasswordService").mockResolvedValue({ getCleartextPwd: vi.fn().mockResolvedValue("pwd") } as any);

            const res = await mod.authorize(req);
            expect(res).toBeInstanceOf(RejectResponse);
            expect(String(res)).toBe("Auth-Type := Reject");
        });

        it("rejects when user requests VLAN that does not match any assignmentsIfRequested VLAN", async () => {
            const req = { username: "test14", requestedVlanId: 999 } as any;
            const user = { username: "test14", id: 23, groups: [1, 2] };

            const mod = new CtGroupsModule(fakeClient(), cfg, fakeLogger());

            vi.spyOn(mod as any, "getDirectory").mockResolvedValue({ lookup: vi.fn().mockResolvedValue(user) } as any);
            vi.spyOn(mod as any, "getPasswordService").mockResolvedValue({ getCleartextPwd: vi.fn().mockResolvedValue("pwd") } as any);

            const res = await mod.authorize(req);
            expect(res).toBeInstanceOf(RejectResponse);
            expect(String(res)).toBe("Auth-Type := Reject");
        });
    });


    describe("snapshot cache (fake ChurchTools client)", () => {
        const base = loadJson("../authorize-fixtures/fullyDefined/config.json");

        function snapshotClient() {
            const getAllPages = vi.fn(async (url: string) => {
                if (url === "/persons") return [{ id: 7, cmsUserId: "Anna" }];
                if (/^\/groups\/\d+\/members$/.test(url)) return [{ personId: 7, groupMemberStatus: "active" }];
                throw new Error("unexpected " + url);
            });
            const get = vi.fn(async (url: string) => {
                throw new Error("unexpected " + url);
            });
            return { getAllPages, get } as any;
        }

        function build(client: any) {
            const mod = new CtGroupsModule(client, { ...base, pathToCacheFile: makeTempCachePath() }, fakeLogger());
            vi.spyOn(mod as any, "getPasswordService").mockResolvedValue({ getCleartextPwd: vi.fn().mockResolvedValue("pw") } as any);
            return mod;
        }

        it("known user makes no ChurchTools call on the second login", async () => {
            const client = snapshotClient();
            const mod = build(client);
            expect(await mod.authorize({ username: "anna" } as any)).toBeInstanceOf(ChallengeResponse);
            const calls = client.getAllPages.mock.calls.length;
            expect(calls).toBeGreaterThan(0);
            expect(await mod.authorize({ username: " ANNA " } as any)).toBeInstanceOf(ChallengeResponse);
            expect(client.getAllPages.mock.calls.length).toBe(calls);
        });

        it("unknown names return null without any ChurchTools call", async () => {
            const client = snapshotClient();
            const mod = build(client);
            await mod.authorize({ username: "anna" } as any);
            const calls = client.getAllPages.mock.calls.length;
            for (const name of ["Guest-4711", "bob", "random-1", "random-2"]) {
                expect(await mod.authorize({ username: name } as any)).toBeNull();
            }
            expect(client.getAllPages.mock.calls.length).toBe(calls);
            expect(client.get).not.toHaveBeenCalled();
        });

        it("a change of the configured groups reloads the snapshot at the next login (item 4)", async () => {
            const client = snapshotClient();
            const pathToCacheFile = makeTempCachePath();
            const first = new CtGroupsModule(client, { ...base, pathToCacheFile }, fakeLogger());
            vi.spyOn(first as any, "getPasswordService").mockResolvedValue({ getCleartextPwd: vi.fn().mockResolvedValue("pw") } as any);
            await first.authorize({ username: "anna" } as any);
            const calls = client.getAllPages.mock.calls.length;

            const same = new CtGroupsModule(client, { ...base, pathToCacheFile }, fakeLogger());
            vi.spyOn(same as any, "getPasswordService").mockResolvedValue({ getCleartextPwd: vi.fn().mockResolvedValue("pw") } as any);
            await same.authorize({ username: "anna" } as any);
            expect(client.getAllPages.mock.calls.length).toBe(calls); // same config: no reload

            const changed = new CtGroupsModule(client, { ...base, pathToCacheFile, wifiAccessGroups: [...base.wifiAccessGroups, 4242] }, fakeLogger());
            vi.spyOn(changed as any, "getPasswordService").mockResolvedValue({ getCleartextPwd: vi.fn().mockResolvedValue("pw") } as any);
            await changed.authorize({ username: "anna" } as any);
            expect(client.getAllPages).toHaveBeenCalledWith("/groups/4242/members");
        });

        it("a change of usernameFieldName reloads the snapshot at the next login (item 4)", async () => {
            const client = snapshotClient();
            const pathToCacheFile = makeTempCachePath();
            const first = new CtGroupsModule(client, { ...base, pathToCacheFile }, fakeLogger());
            vi.spyOn(first as any, "getPasswordService").mockResolvedValue({ getCleartextPwd: vi.fn().mockResolvedValue("pw") } as any);
            await first.authorize({ username: "anna" } as any);
            const persons = () => client.getAllPages.mock.calls.filter((c: any[]) => c[0] === "/persons").length;
            expect(persons()).toBe(1);

            const changed = new CtGroupsModule(client, { ...base, pathToCacheFile, credentials: { ...base.credentials, usernameFieldName: "email" } }, fakeLogger());
            vi.spyOn(changed as any, "getPasswordService").mockResolvedValue({ getCleartextPwd: vi.fn().mockResolvedValue("pw") } as any);
            await changed.authorize({ username: "anna" } as any);
            expect(persons()).toBe(2);
        });

        it("exposes its cache path (item 10)", () => {
            const pathToCacheFile = makeTempCachePath();
            expect(new CtGroupsModule(snapshotClient(), { ...base, pathToCacheFile }, fakeLogger()).cachePath).toBe(pathToCacheFile);
        });

        it("refresh() loads the snapshot", async () => {
            const client = snapshotClient();
            const mod = build(client);
            await mod.refresh();
            expect(client.getAllPages).toHaveBeenCalledWith("/persons");
        });
    });

});
