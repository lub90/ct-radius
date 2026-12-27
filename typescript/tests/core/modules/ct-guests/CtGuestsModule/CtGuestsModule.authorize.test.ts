import { describe, it, expect, vi, beforeEach } from "vitest";
import { CtGuestsModule } from "../../../../../src/core/modules/ct-guests/CtGuestsModule";
import { ChallengeResponse, RejectResponse } from "../../../../../src/types/RadiusResponse";
import type { UserRequest } from "../../../../../src/types/UserRequest";
import type { ChurchToolsClientType } from "../../../../../src/core/churchtoolsSetup";
import pino from "pino";



// ------------------------------
// Test Suite
// ------------------------------
const mockGet = vi.fn();

describe("CtGuestsModule.authorize()", () => {
  let mockClient: ChurchToolsClientType;
  let mockLogger: pino.Logger;
  let module: CtGuestsModule;

  const config = {
    cachePath: "/tmp/test.sqlite",
    vlansRequired: false,
  };

  beforeEach(() => {
    vi.clearAllMocks();

    mockClient = {
      get: vi.fn(),
      post: vi.fn(),
      put: vi.fn(),
      delete: vi.fn(),
    } as any;

    mockLogger = pino({ level: "silent" });

    module = makeModule(config);
  });

  // the cache is replaced by a lookup stub; the snapshot itself is tested in loadGuestsSnapshot/cache tests
  function makeModule(cfg: any): CtGuestsModule {
    const m = new CtGuestsModule(mockClient, cfg, mockLogger);
    (m as any).getDirectory = async () => ({ lookup: mockGet });
    return m;
  }

  // ---------------------------------------------------------------------------
  // USER NOT FOUND
  // ---------------------------------------------------------------------------
  it("returns null when user is not found", async () => {
    mockGet.mockResolvedValue(undefined);

    const req: UserRequest = { username: "ghost", requestedVlanId: undefined };
    const result = await module.authorize(req);

    expect(result).toBeNull();
  });

  // ---------------------------------------------------------------------------
  // VALID USER → CHALLENGE RESPONSE
  // ---------------------------------------------------------------------------
  it("returns ChallengeResponse for valid user", async () => {
    mockGet.mockResolvedValue({
      username: "alice",
      password: "pw123",
      valid: {
        from: new Date("2025-01-01"),
        to: new Date("2099-12-31"),
      },
    });

    const req: UserRequest = { username: "alice", requestedVlanId: undefined };
    const result = await module.authorize(req);

    expect(result).toBeInstanceOf(ChallengeResponse);
    expect(result?.cleartextPassword).toBe("pw123");
    expect(String(result)).toBe('Cleartext-Password := "pw123"');
  });

  // ---------------------------------------------------------------------------
  // VALIDITY PERIOD
  // ---------------------------------------------------------------------------
  it("rejects user when validity period has expired", async () => {
    mockGet.mockResolvedValue({
      username: "alice",
      password: "pw123",
      valid: {
        from: new Date("2020-01-01"),
        to: new Date("2020-12-31"), // long expired
      },
    });

    const req: UserRequest = { username: "alice", requestedVlanId: undefined };
    const result = await module.authorize(req);

    expect(result).toBeInstanceOf(RejectResponse);

    expect(String(result)).toBe("Auth-Type := Reject");
  });

  it("rejects user when validity period has not started yet", async () => {
    mockGet.mockResolvedValue({
      username: "alice",
      password: "pw123",
      valid: {
        from: new Date("2099-01-01"), // far in the future
        to: new Date("2099-12-31"),
      },
    });

    const req: UserRequest = { username: "alice", requestedVlanId: undefined };
    const result = await module.authorize(req);

    expect(result).toBeInstanceOf(RejectResponse);

    expect(String(result)).toBe("Auth-Type := Reject");
  });

  it("permanent guest is accepted after valid.from", async () => {
    mockGet.mockResolvedValue({ username: "tv", password: "pw123", valid: { from: new Date("2020-01-01"), to: null } });
    const result = await module.authorize({ username: "tv", requestedVlanId: undefined });
    expect(result).toBeInstanceOf(ChallengeResponse);
  });

  it("permanent guest is rejected before valid.from", async () => {
    mockGet.mockResolvedValue({ username: "tv", password: "pw123", valid: { from: new Date("2099-01-01"), to: null } });
    const result = await module.authorize({ username: "tv", requestedVlanId: undefined });
    expect(result).toBeInstanceOf(RejectResponse);
  });

  // ---------------------------------------------------------------------------
  // VLAN HANDLING
  // ---------------------------------------------------------------------------
  it("includes VLAN attributes when user has assignedVlan", async () => {
    const moduleWithAllowedVlans = makeModule({
      ...config,
      allowedVlans: [20]
    });

    mockGet.mockResolvedValue({
      username: "alice",
      password: "pw123",
      assignedVlan: 20,
      valid: {
        from: new Date("2025-01-01"),
        to: new Date("2099-12-31"),
      },
    });

    const req: UserRequest = { username: "alice", requestedVlanId: undefined };
    const result = await moduleWithAllowedVlans.authorize(req);

    expect(result).toBeInstanceOf(ChallengeResponse);
    expect(result.vlan).toBeDefined();
    expect(result.vlan.tunnelPrivateGroupId).toBe(20);
    expect(String(result)).toBe(['Cleartext-Password := "pw123"', "Ct-Tunnel-Type := 13", "Ct-Tunnel-Medium-Type := 6", "Ct-Tunnel-Private-Group-Id := 20"].join("\n"));
    expect(result.vlan.tunnelType).toBe(13);
    expect(result.vlan.tunnelMediumType).toBe(6);
  });

  it("omits VLAN attributes when user has no assignedVlan", async () => {
    mockGet.mockResolvedValue({
      username: "alice",
      password: "pw123",
      valid: {
        from: new Date("2025-01-01"),
        to: new Date("2099-12-31"),
      },
    });

    const req: UserRequest = { username: "alice", requestedVlanId: undefined };
    const result = await module.authorize(req);

    expect(result).toBeInstanceOf(ChallengeResponse);
    expect(result.vlan).toBeUndefined();
    expect(String(result)).toBe('Cleartext-Password := "pw123"');
  });

  // ---------------------------------------------------------------------------
  // VLAN REQUIREMENT ENFORCEMENT
  // ---------------------------------------------------------------------------
  it("rejects when vlansRequired=true and user has no VLAN", async () => {
    const moduleWithVlanRequired = makeModule({
      ...config,
      vlansRequired: true,
      allowedVlans: [10],
    });

    mockGet.mockResolvedValue({
      username: "alice",
      password: "pw123",
      valid: {
        from: new Date("2025-01-01"),
        to: new Date("2099-12-31"),
      },
    });

    const req: UserRequest = { username: "alice", requestedVlanId: undefined };
    expect(String(await moduleWithVlanRequired.authorize(req))).toBe("Auth-Type := Reject");
  });

  // ---------------------------------------------------------------------------
  // ERROR HANDLING
  // ---------------------------------------------------------------------------
  it("throws when GuestDataService.get() throws", async () => {
    mockGet.mockRejectedValue(new Error("backend-fail"));

    const req: UserRequest = { username: "alice", requestedVlanId: undefined };

    await expect(module.authorize(req)).rejects.toThrow("backend-fail");
  });

  it("throws when guest user has invalid date format", async () => {
    mockGet.mockResolvedValue({
      username: "alice",
      password: "pw123",
      valid: {
        from: "not-a-date" as unknown as Date,
        to: new Date("2099-12-31"),
      },
    });

    const req: UserRequest = { username: "alice", requestedVlanId: undefined };

    await expect(module.authorize(req)).rejects.toThrow();
  });


  // ---------------------------------------------------------------------------
  // VLAN ALLOWED LIST VALIDATION
  // ---------------------------------------------------------------------------

  describe("VLAN allowed list validation", () => {
    it("rejects when returned VLAN is not in allowedVlans (user requested VLAN)", async () => {
      const moduleWithAllowed = makeModule({
        ...config,
        allowedVlans: [10, 20, 30],
      });

      mockGet.mockResolvedValue({
        username: "alice",
        password: "pw123",
        assignedVlan: 99, // not allowed
        valid: {
          from: new Date("2025-01-01"),
          to: new Date("2099-12-31"),
        },
      });

      const req: UserRequest = { username: "alice", requestedVlanId: 99 };

      expect(String(await moduleWithAllowed.authorize(req))).toBe("Auth-Type := Reject");
    });

    it("rejects when returned VLAN is not in allowedVlans (vlansRequired=true, no requested VLAN)", async () => {
      const moduleWithAllowed = makeModule({
        ...config,
        vlansRequired: true,
        allowedVlans: [10, 20, 30],
      });

      mockGet.mockResolvedValue({
        username: "alice",
        password: "pw123",
        assignedVlan: 99, // not allowed
        valid: {
          from: new Date("2025-01-01"),
          to: new Date("2099-12-31"),
        },
      });

      const req: UserRequest = { username: "alice", requestedVlanId: undefined };

      expect(String(await moduleWithAllowed.authorize(req))).toBe("Auth-Type := Reject");
    });

    it("rejects when returned VLAN is not in allowedVlans (vlansRequired=false)", async () => {
      const moduleWithAllowed = makeModule({
        ...config,
        vlansRequired: false,
        allowedVlans: [10, 20, 30],
      });

      mockGet.mockResolvedValue({
        username: "alice",
        password: "pw123",
        assignedVlan: 99, // not allowed
        valid: {
          from: new Date("2025-01-01"),
          to: new Date("2099-12-31"),
        },
      });

      const req: UserRequest = { username: "alice", requestedVlanId: undefined };

      expect(String(await moduleWithAllowed.authorize(req))).toBe("Auth-Type := Reject");
    });
  });

  // ---------------------------------------------------------------------------
  // USER REQUESTS SPECIFIC VLAN BUT WRONG VLAN IS RETURNED
  // ---------------------------------------------------------------------------

  describe("User requests specific VLAN but wrong VLAN is returned", () => {
    it("rejects when user requests VLAN X but backend returns VLAN Y (vlansRequired=true)", async () => {
      const moduleWithRequired = makeModule({
        ...config,
        vlansRequired: true,
        allowedVlans: [55, 101, 20]
      });

      mockGet.mockResolvedValue({
        username: "alice",
        password: "pw123",
        assignedVlan: 20, // backend returns VLAN 20
        valid: {
          from: new Date("2025-01-01"),
          to: new Date("2025-12-31"),
        },
      });

      const req: UserRequest = { username: "alice", requestedVlanId: 30 }; // user wants VLAN 30

      const result = await moduleWithRequired.authorize(req);
      expect(result).toBeInstanceOf(RejectResponse);
      expect(String(result)).toBe("Auth-Type := Reject");
    });

    it("rejects when user requests VLAN X and vlansRequired=true but backend returns no VLAN", async () => {
      const moduleWithRequired = makeModule({
        ...config,
        vlansRequired: true,
        allowedVlans: [30],
      });

      mockGet.mockResolvedValue({
        username: "alice",
        password: "pw123",
        valid: {
          from: new Date("2025-01-01"),
          to: new Date("2099-12-31"),
        },
        // no assignedVlan
      });

      const req: UserRequest = { username: "alice", requestedVlanId: 30 };

      expect(String(await moduleWithRequired.authorize(req))).toBe("Auth-Type := Reject");
    });

    it("rejects when user requests an allowed VLAN but backend returns no VLAN", async () => {
      const moduleWithAllowed = makeModule({
        ...config,
        vlansRequired: false,
        allowedVlans: [10, 20, 30],
      });

      mockGet.mockResolvedValue({
        username: "alice",
        password: "pw123",
        valid: {
          from: new Date("2025-01-01"),
          to: new Date("2099-12-31"),
        },
        // backend returns NO VLAN
      });

      const req: UserRequest = { username: "alice", requestedVlanId: 20 };

      const result = await moduleWithAllowed.authorize(req);
      expect(result).toBeInstanceOf(RejectResponse);
      expect(String(result)).toBe("Auth-Type := Reject");
    });


    it("rejects when user requests an allowed VLAN but backend returns a different VLAN", async () => {
      const moduleWithAllowed = makeModule({
        ...config,
        vlansRequired: true,
        allowedVlans: [10, 20, 30],
      });

      mockGet.mockResolvedValue({
        username: "alice",
        password: "pw123",
        assignedVlan: 30, // backend returns VLAN 30
        valid: {
          from: new Date("2025-01-01"),
          to: new Date("2099-12-31"),
        },
      });

      const req: UserRequest = { username: "alice", requestedVlanId: 20 };

      const result = await moduleWithAllowed.authorize(req);
      expect(result).toBeInstanceOf(RejectResponse);
      expect(String(result)).toBe("Auth-Type := Reject");
    });


    it("allows user when requested VLAN matches backend VLAN (vlansRequired=true)", async () => {
      const moduleWithRequired = makeModule({
        ...config,
        vlansRequired: true,
        allowedVlans: [30, 44, 50]
      });

      mockGet.mockResolvedValue({
        username: "alice",
        password: "pw123",
        assignedVlan: 30, // backend returns VLAN 30
        valid: {
          from: new Date("2025-01-01"),
          to: new Date("2099-12-31"),
        },
      });

      const req: UserRequest = { username: "alice", requestedVlanId: 30 };

      const result = await moduleWithRequired.authorize(req);

      expect(result).toBeInstanceOf(ChallengeResponse);
      expect(result.cleartextPassword).toBe("pw123");
      expect(result.vlan).toBeDefined();
      expect(result.vlan.tunnelPrivateGroupId).toBe(30);
      expect(String(result)).toBe(['Cleartext-Password := "pw123"', "Ct-Tunnel-Type := 13", "Ct-Tunnel-Medium-Type := 6", "Ct-Tunnel-Private-Group-Id := 30"].join("\n"));
      expect(result.vlan.tunnelType).toBe(13);
      expect(result.vlan.tunnelMediumType).toBe(6);
    });

  });



  describe("Password handling edge cases", () => {
    it("throws on cleartext password with special characters", async () => {
      const specialPassword = "P@ssw0rd! café-ß-µ-漢字";

      mockGet.mockResolvedValue({
        username: "alice",
        password: specialPassword,
        valid: {
          from: new Date("2025-01-01"),
          to: new Date("2099-12-31"),
        },
      });

      const req: UserRequest = { username: "alice", requestedVlanId: undefined };
      await expect(module.authorize(req)).rejects.toThrow();
    });

    it("answers with a password of 256 characters and refuses a longer one", async () => {
      const guest = (length: number) => ({
        username: "alice",
        password: "x".repeat(length),
        valid: { from: new Date("2025-01-01"), to: new Date("2099-12-31") }
      });
      const req: UserRequest = { username: "alice", requestedVlanId: undefined };

      mockGet.mockResolvedValue(guest(256));
      const result = await module.authorize(req);
      expect(result).toBeInstanceOf(ChallengeResponse);
      expect(result.cleartextPassword).toBe("x".repeat(256));

      mockGet.mockResolvedValue(guest(257));
      await expect(module.authorize(req)).rejects.toThrow(/longer than 256 characters/);
    });
  });


  describe("Username edge cases", () => {
    it("hands the requested name to the cache, which ignores case", async () => {
      mockGet.mockResolvedValue({
        username: "TestUser",
        password: "pw1",
        valid: { from: new Date("2025-01-01"), to: new Date("2099-12-31") },
      });

      const res = await module.authorize({ username: "testUSER", requestedVlanId: undefined });

      expect(mockGet).toHaveBeenCalledWith("testUSER");
      expect(res).toBeInstanceOf(ChallengeResponse);
      expect((res as ChallengeResponse).cleartextPassword).toBe("pw1");
    });

    it("handles very long usernames", async () => {
      const longUsername = "u".repeat(1000);

      mockGet.mockResolvedValue({
        username: longUsername,
        password: "pw123",
        valid: {
          from: new Date("2025-01-01"),
          to: new Date("2099-12-31"),
        },
      });

      const req: UserRequest = { username: longUsername, requestedVlanId: undefined };
      const result = await module.authorize(req);

      expect(result).toBeInstanceOf(ChallengeResponse);
    });
  });



  describe("VLAN edge values", () => {
    it("handles VLAN ID 0", async () => {
      const moduleWithAllowed = makeModule({
        ...config,
        allowedVlans: [0],
      });

      mockGet.mockResolvedValue({
        username: "alice",
        password: "pw123",
        assignedVlan: 0,
        valid: {
          from: new Date("2025-01-01"),
          to: new Date("2099-12-31"),
        },
      });

      const req: UserRequest = { username: "alice", requestedVlanId: undefined };
      const result = await moduleWithAllowed.authorize(req);

      expect(result).toBeInstanceOf(ChallengeResponse);
      expect(result.vlan).toBeDefined();
      expect(result.vlan.tunnelPrivateGroupId).toBe(0);
      expect(String(result)).toBe(['Cleartext-Password := "pw123"', "Ct-Tunnel-Type := 13", "Ct-Tunnel-Medium-Type := 6", "Ct-Tunnel-Private-Group-Id := 0"].join("\n"));
    });

    it("guest with VLAN 0 in allowedVlans gets VLAN 0", async () => {
      const moduleWithAllowed = makeModule({ ...config, allowedVlans: [0] });
      mockGet.mockResolvedValue({
        username: "alice",
        password: "pw123",
        assignedVlan: 0,
        valid: { from: new Date("2025-01-01"), to: new Date("2099-12-31") },
      });

      const result = await moduleWithAllowed.authorize({ username: "alice", requestedVlanId: undefined });

      expect(result).toBeInstanceOf(ChallengeResponse);
      expect(result.vlan.tunnelPrivateGroupId).toBe(0);
      expect(String(result)).toBe(['Cleartext-Password := "pw123"', "Ct-Tunnel-Type := 13", "Ct-Tunnel-Medium-Type := 6", "Ct-Tunnel-Private-Group-Id := 0"].join("\n"));
      expect(result.toString()).toContain("Ct-Tunnel-Private-Group-Id := 0");
    });

    it("handles maximum VLAN ID 4094", async () => {
      const moduleWithAllowed = makeModule({
        ...config,
        allowedVlans: [4094],
      });

      mockGet.mockResolvedValue({
        username: "alice",
        password: "pw123",
        assignedVlan: 4094,
        valid: {
          from: new Date("2025-01-01"),
          to: new Date("2099-12-31"),
        },
      });

      const req: UserRequest = { username: "alice", requestedVlanId: undefined };
      const result = await moduleWithAllowed.authorize(req);

      expect(result).toBeInstanceOf(ChallengeResponse);
      expect(result.vlan).toBeDefined();
      expect(result.vlan.tunnelPrivateGroupId).toBe(4094);
      expect(String(result)).toBe(['Cleartext-Password := "pw123"', "Ct-Tunnel-Type := 13", "Ct-Tunnel-Medium-Type := 6", "Ct-Tunnel-Private-Group-Id := 4094"].join("\n"));
    });
  });




});
