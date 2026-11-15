import { describe, it, expect, vi } from "vitest";
import { tmpdir } from "os";
import { join } from "path";
import { randomUUID } from "crypto";
import { CtGuestsModule } from "../../../../../src/core/modules/ct-guests/CtGuestsModule";
import { ChallengeResponse, RejectResponse } from "../../../../../src/types/RadiusResponse";

const logger = () => ({ warn: vi.fn(), info: vi.fn(), error: vi.fn() }) as any;

const guest = (username: string, from: string, to: string) => ({
  id: 1,
  value: JSON.stringify({ username, password: "pw-" + username, valid: { from, to } })
});

/** Client whose guest list can be changed between logins; counts the value fetches. */
function makeClient(initial: any[]) {
  const state = { values: initial, fetches: 0 };
  const get = vi.fn(async (url: string) => {
    if (url === "/custommodules/ctradius") return { id: 9 };
    if (url === "/custommodules/9/customdatacategories") return [{ id: 4, customModuleId: 9, name: "guests" }];
    if (url === "/custommodules/9/customdatacategories/4/customdatavalues") {
      state.fetches++;
      return state.values;
    }
    throw new Error("unexpected " + url);
  });
  return { client: { get } as any, state };
}

const cfg = () => ({ cachePath: join(tmpdir(), `ct-guests-${randomUUID()}.sqlite`), vlansRequired: false });

describe("CtGuestsModule with the snapshot cache", () => {
  it("new guest is found right after a refresh triggered by the login", async () => {
    const { client, state } = makeClient([guest("alice", "2025-01-01", "2099-12-31")]);
    const mod = new CtGuestsModule(client, cfg(), logger());
    expect(await mod.authorize({ username: "alice" } as any)).toBeInstanceOf(ChallengeResponse);

    state.values = [...state.values, guest("bob", "2025-01-01", "2099-12-31")];
    const res: any = await mod.authorize({ username: "Bob" } as any);
    expect(res).toBeInstanceOf(ChallengeResponse);
    expect(res.cleartextPassword).toBe("pw-bob");
  });

  it("known guest makes no call on the second login", async () => {
    const { client, state } = makeClient([guest("alice", "2025-01-01", "2099-12-31")]);
    const mod = new CtGuestsModule(client, cfg(), logger());
    await mod.authorize({ username: "alice" } as any);
    const calls = client.get.mock.calls.length;
    await mod.authorize({ username: "alice" } as any);
    expect(client.get.mock.calls.length).toBe(calls);
    expect(state.fetches).toBe(1);
  });

  it("unknown guest is marked and does not refresh again", async () => {
    const { client, state } = makeClient([guest("alice", "2025-01-01", "2099-12-31")]);
    const mod = new CtGuestsModule(client, cfg(), logger());
    expect(await mod.authorize({ username: "ghost" } as any)).toBeNull();
    expect(await mod.authorize({ username: "ghost" } as any)).toBeNull();
    expect(state.fetches).toBe(1);
  });

  it("invalid guest entry fails the refresh and keeps the old list", async () => {
    const { client, state } = makeClient([guest("alice", "2025-01-01", "2099-12-31")]);
    const mod = new CtGuestsModule(client, cfg(), logger());
    await mod.authorize({ username: "alice" } as any);

    state.values = [{ id: 2, value: JSON.stringify({ username: "broken" }) }];
    await expect(mod.refresh()).rejects.toThrow(/no valid guest record/); // the snapshot is kept
    const res: any = await mod.authorize({ username: "alice" } as any);
    expect(res).toBeInstanceOf(ChallengeResponse);
  });

  it("validity is checked against now, not the refresh time", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-06-01T10:00:00Z"));
      const { client } = makeClient([guest("alice", "2026-01-01T00:00:00Z", "2026-06-01T12:00:00Z")]);
      const mod = new CtGuestsModule(client, cfg(), logger());
      expect(await mod.authorize({ username: "alice" } as any)).toBeInstanceOf(ChallengeResponse);

      vi.setSystemTime(new Date("2026-06-01T13:00:00Z"));
      expect(await mod.authorize({ username: "alice" } as any)).toBeInstanceOf(RejectResponse);
    } finally {
      vi.useRealTimers();
    }
  });

  it("dates read back from the SQLite snapshot are real Dates (not-yet-valid guest is rejected)", async () => {
    const { client } = makeClient([
      guest("future", "2099-01-01T00:00:00Z", "2099-12-31T00:00:00Z"),
      guest("past", "2020-01-01T00:00:00Z", "2020-12-31T00:00:00Z"),
      guest("now", "2025-01-01T00:00:00Z", "2099-12-31T00:00:00Z")
    ]);
    const c = cfg();
    // first module fills the file, a second one (a new login process) only reads it
    await new CtGuestsModule(client, c, logger()).authorize({ username: "now" } as any);
    const calls = client.get.mock.calls.length;
    const reader = new CtGuestsModule(client, c, logger());
    expect(await reader.authorize({ username: "future" } as any)).toBeInstanceOf(RejectResponse);
    expect(await reader.authorize({ username: "past" } as any)).toBeInstanceOf(RejectResponse);
    expect(await reader.authorize({ username: "now" } as any)).toBeInstanceOf(ChallengeResponse);
    expect(client.get.mock.calls.length).toBe(calls);
  });

  it("two guests with the same name are both dropped", async () => {
    const { client } = makeClient([
      guest("Twin", "2025-01-01", "2099-12-31"),
      guest("twin", "2025-01-01", "2099-12-31"),
      guest("ok", "2025-01-01", "2099-12-31")
    ]);
    const log = logger();
    const mod = new CtGuestsModule(client, cfg(), log);
    expect(await mod.authorize({ username: "twin" } as any)).toBeNull();
    expect(await mod.authorize({ username: "ok" } as any)).toBeInstanceOf(ChallengeResponse);
    expect(log.warn).toHaveBeenCalled();
  });

  it("refresh() reloads the list", async () => {
    const { client, state } = makeClient([guest("alice", "2025-01-01", "2099-12-31")]);
    const mod = new CtGuestsModule(client, cfg(), logger());
    await mod.refresh();
    expect(state.fetches).toBe(1);
  });
});
