import { describe, it, expect, vi } from "vitest";
import { CtGuestsModule } from "../../../../../src/core/modules/ct-guests/CtGuestsModule";
import { ChallengeResponse, RejectResponse } from "../../../../../src/types/RadiusResponse";

const base = { cachePath: "/tmp/test.sqlite", vlansRequired: false };
const valid = { from: new Date("2025-01-01"), to: new Date("2099-12-31") };

function setup(cfg: any, entry: any) {
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as any;
  const m = new CtGuestsModule({ get: vi.fn() } as any, { ...base, ...cfg }, logger);
  (m as any).getDirectory = async () => ({ lookup: async () => entry });
  return { m, logger };
}

describe("ct-guests VLAN rules", () => {
  it("vlansRequired with empty allowedVlans is a startup error", () => {
    expect(() => new CtGuestsModule({ get: vi.fn() } as any, { ...base, vlansRequired: true, allowedVlans: [] }, { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as any))
      .toThrow(/vlansRequired.*allowedVlans/s);
  });

  it("null VLAN is no VLAN", async () => {
    const { m } = setup({}, { username: "alice", password: "pw", assignedVlan: null, valid });
    const res = await m.authorize({ username: "alice", requestedVlanId: undefined });
    expect(res).toBeInstanceOf(ChallengeResponse);
    expect((res as any).vlan).toBeUndefined();
  });

  it("null VLAN with vlansRequired is a normal reject", async () => {
    const { m, logger } = setup({ vlansRequired: true, allowedVlans: [10] }, { username: "alice", password: "pw", assignedVlan: null, valid });
    const res = await m.authorize({ username: "alice", requestedVlanId: undefined });
    expect(res).toBeInstanceOf(RejectResponse);
    expect(logger.info).toHaveBeenCalledWith("Guest user 'alice' has no VLAN assigned, but VLANs are required - denying access");
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("VLAN not in allowedVlans is a normal reject, logged as info", async () => {
    const { m, logger } = setup({ allowedVlans: [10] }, { username: "alice", password: "pw", assignedVlan: 99, valid });
    const res = await m.authorize({ username: "alice", requestedVlanId: undefined });
    expect(res).toBeInstanceOf(RejectResponse);
    expect(logger.info).toHaveBeenCalledWith("Guest user 'alice' is assigned to VLAN 99, which is not in allowedVlans - denying access");
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("empty allowedVlans rejects a guest with a VLAN, accepts one without", async () => {
    const withVlan = setup({ allowedVlans: [] }, { username: "alice", password: "pw", assignedVlan: 10, valid });
    expect(await withVlan.m.authorize({ username: "alice", requestedVlanId: undefined })).toBeInstanceOf(RejectResponse);
    const without = setup({ allowedVlans: [] }, { username: "bob", password: "pw", valid });
    expect(await without.m.authorize({ username: "bob", requestedVlanId: undefined })).toBeInstanceOf(ChallengeResponse);
  });
});
