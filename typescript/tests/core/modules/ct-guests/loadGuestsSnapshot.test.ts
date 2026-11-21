import { describe, it, expect, vi } from "vitest";
import { loadGuestsSnapshot } from "../../../../src/core/modules/ct-guests/loadGuestsSnapshot.js";

const guest = (username: string, extra: object = {}) => ({
  id: 1,
  value: JSON.stringify({
    username,
    password: "pw",
    valid: { from: "2025-01-01T00:00:00Z", to: "2099-12-31T00:00:00Z" },
    ...extra
  })
});

interface Routes {
  values?: any[];
  module?: Error;
  categories?: any[];
}

function makeClient(r: Routes) {
  const get = vi.fn(async (url: string) => {
    if (url === "/custommodules/ctradius") {
      if (r.module) throw r.module;
      return { id: 9 };
    }
    if (url === "/custommodules/9/customdatacategories") {
      return r.categories ?? [{ id: 4, customModuleId: 9, name: "guests" }];
    }
    if (url === "/custommodules/9/customdatacategories/4/customdatavalues") {
      return r.values ?? [];
    }
    throw new Error("unexpected " + url);
  });
  return { get } as any;
}

const noRules = { allowedVlans: [] as number[], vlansRequired: false };
const makeLogger = () => ({ warn: vi.fn(), info: vi.fn(), error: vi.fn() }) as any;

describe("loadGuestsSnapshot", () => {
  it("keys guests by trimmed lower-case username and parses dates", async () => {
    const snap = await loadGuestsSnapshot(makeClient({ values: [guest("Alice"), guest("bob")] }), makeLogger(), noRules);
    expect(Object.keys(snap.entries).sort()).toEqual(["alice", "bob"]);
    expect(snap.entries["alice"]!.valid.to).toBeInstanceOf(Date);
  });

  it("accepts an empty guest list", async () => {
    const snap = await loadGuestsSnapshot(makeClient({ values: [] }), makeLogger(), noRules);
    expect(snap.entries).toEqual({});
  });

  it("invalid guest record is skipped, the others load", async () => {
    const logger = makeLogger();
    const bad = { id: 2, value: JSON.stringify({ username: "x", password: "secret-pw" }) };
    const notJson = { id: 7, value: "{nope secret-pw" };
    const snap = await loadGuestsSnapshot(makeClient({ values: [guest("a"), bad, notJson] }), logger, noRules);
    expect(Object.keys(snap.entries)).toEqual(["a"]);
    expect(logger.error).toHaveBeenCalledTimes(2);
    const logs = logger.error.mock.calls.map((c: any[]) => JSON.stringify(c));
    expect(logs.some((m: string) => m.includes("x"))).toBe(true);
    expect(logs.some((m: string) => m.includes("7"))).toBe(true);
    expect(logs.some((m: string) => m.includes("secret-pw"))).toBe(false);
  });

  it("all guest records invalid fails the refresh", async () => {
    const bad = { id: 2, value: JSON.stringify({ username: "x" }) };
    await expect(
      loadGuestsSnapshot(makeClient({ values: [bad, { id: 3, value: "{nope" }] }), makeLogger(), noRules)
    ).rejects.toThrow(/no valid guest record among 2/);
  });

  it("an answer that is not a list fails the refresh", async () => {
    await expect(loadGuestsSnapshot(makeClient({ values: { data: [] } as any }), makeLogger(), noRules)).rejects.toThrow();
  });

  it("a list of only duplicate usernames is not a format change", async () => {
    const snap = await loadGuestsSnapshot(makeClient({ values: [guest("d"), guest("D")] }), makeLogger(), noRules);
    expect(snap.entries).toEqual({});
  });

  it("fails when the guests category is missing", async () => {
    await expect(loadGuestsSnapshot(makeClient({ categories: [] }), makeLogger(), noRules)).rejects.toThrow(/guest data/);
  });

  it("fails when the extension is not installed", async () => {
    await expect(loadGuestsSnapshot(makeClient({ module: new Error("HTTP 404") }), makeLogger(), noRules)).rejects.toThrow(/guest data/);
  });

  it("drops both guests of a duplicate username with a warning", async () => {
    const logger = makeLogger();
    const snap = await loadGuestsSnapshot(
      makeClient({ values: [guest("Dup"), guest("dup "), guest("ok")] }),
      logger,
      noRules
    );
    expect(Object.keys(snap.entries)).toEqual(["ok"]);
    expect(logger.warn).toHaveBeenCalledWith({ username: "dup" }, expect.stringContaining("ignored"));
  });
});

describe("loadGuestsSnapshot VLAN rule warnings", () => {
  const guestWith = (username: string, extra: object) => ({
    id: 1,
    value: JSON.stringify({ username, password: "secret-pw", valid: { from: "2025-01-01T00:00:00Z", to: "2099-12-31T00:00:00Z" }, ...extra })
  });

  it("refresh warns about guests the VLAN rules would reject", async () => {
    const logger = makeLogger();
    const values = [
      guestWith("novlan", {}),
      guestWith("badvlan", { assignedVlan: 99 }),
      guestWith("okvlan", { assignedVlan: 10 }),
      guestWith("nullvlan", { assignedVlan: null })
    ];
    const snap = await loadGuestsSnapshot(makeClient({ values }), logger, { allowedVlans: [10], vlansRequired: true });
    expect(Object.keys(snap.entries).sort()).toEqual(["badvlan", "novlan", "nullvlan", "okvlan"]);
    const msgs = logger.warn.mock.calls.map((c: any[]) => c.join(" "));
    expect(msgs.filter((m: string) => m.includes("novlan"))).toHaveLength(1);
    expect(msgs.filter((m: string) => m.includes("nullvlan"))).toHaveLength(1);
    expect(msgs.filter((m: string) => m.includes("badvlan") && m.includes("99"))).toHaveLength(1);
    expect(msgs.some((m: string) => m.includes("okvlan"))).toBe(false);
    expect(msgs.some((m: string) => m.includes("secret-pw"))).toBe(false);
  });
});

describe("loadGuestsSnapshot refresh warnings, extra cases", () => {
  const rec = (id: number, username: string, extra: object = {}) => ({
    id,
    value: JSON.stringify({ username, password: "secret-pw", valid: { from: "2025-01-01T00:00:00Z", to: "2099-12-31T00:00:00Z" }, ...extra })
  });

  it("no VLAN warning for an already expired guest", async () => {
    const logger = makeLogger();
    const values = [
      rec(1, "old", { assignedVlan: 99, valid: { from: "2020-01-01T00:00:00Z", to: "2020-02-01T00:00:00Z" } }),
      rec(2, "current", { assignedVlan: 98 })
    ];
    await loadGuestsSnapshot(makeClient({ values }), logger, { allowedVlans: [10], vlansRequired: true });
    const msgs = logger.warn.mock.calls.map((c: any[]) => c.join(" "));
    expect(msgs.some((m: string) => m.includes("old"))).toBe(false);
    expect(msgs.some((m: string) => m.includes("current"))).toBe(true);
  });

  it("an invalid record with the same username still drops the valid one", async () => {
    const logger = makeLogger();
    const bad = { id: 5, value: JSON.stringify({ username: "Twin", password: "secret-pw" }) };
    const snap = await loadGuestsSnapshot(makeClient({ values: [rec(1, "twin"), bad, rec(2, "ok")] }), logger, noRules);
    expect(Object.keys(snap.entries)).toEqual(["ok"]);
    expect(logger.warn).toHaveBeenCalledWith({ username: "twin" }, expect.stringContaining("ignored"));
  });

  it("warns about a password with characters ct-radius refuses, without logging it", async () => {
    const logger = makeLogger();
    const values = [
      { id: 1, value: JSON.stringify({ username: "umlaut", password: "pässword-1", valid: { from: "2025-01-01T00:00:00Z", to: "2099-12-31T00:00:00Z" } }) },
      rec(2, "fine")
    ];
    await loadGuestsSnapshot(makeClient({ values }), logger, noRules);
    const msgs = logger.warn.mock.calls.map((c: any[]) => JSON.stringify(c));
    expect(msgs.filter((m: string) => m.includes("umlaut"))).toHaveLength(1);
    expect(msgs.some((m: string) => m.includes("fine"))).toBe(false);
    expect(msgs.some((m: string) => m.includes("pässword"))).toBe(false);
  });
});

describe("loadGuestsSnapshot permanent guests", () => {
  const perm = (username: string, extra: object = {}) => ({
    id: 1,
    value: JSON.stringify({ username, password: "secret-pw", valid: { from: "2025-01-01T00:00:00Z", to: null }, ...extra })
  });

  it("keeps permanent guests", async () => {
    const snap = await loadGuestsSnapshot(makeClient({ values: [perm("tv")] }), makeLogger(), noRules);
    expect(snap.entries["tv"]!.valid.to).toBeNull();
  });

  it("warns about VLAN rules of a permanent guest without throwing", async () => {
    const logger = makeLogger();
    const snap = await loadGuestsSnapshot(makeClient({ values: [perm("tv", { assignedVlan: 99 })] }), logger, { allowedVlans: [10], vlansRequired: true });
    expect(Object.keys(snap.entries)).toEqual(["tv"]);
    const msgs = logger.warn.mock.calls.map((c: any[]) => c.join(" "));
    expect(msgs.some((m: string) => m.includes("tv") && m.includes("99"))).toBe(true);
  });
});
