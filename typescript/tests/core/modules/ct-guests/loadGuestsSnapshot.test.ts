import { afterAll, afterEach, beforeAll, beforeEach, describe, it, expect, vi } from "vitest";
import { createChurchToolsClient } from "../../../../src/core/churchtoolsSetup.js";
import { FakeChurchTools } from "../../../fakes/FakeChurchTools.js";
import { makeTestCa, trustTestCa } from "../../../fakes/testCa.js";
import { guestsStillPresent, loadGuestsSnapshot, NoUsableGuestError } from "../../../../src/core/modules/ct-guests/loadGuestsSnapshot.js";

const guest = (username: string, extra: object = {}) => ({
  id: 1,
  value: JSON.stringify({
    username,
    password: "pw",
    valid: { from: "2025-01-01T00:00:00Z", to: "2099-12-31T00:00:00Z" },
    ...extra
  })
});

describe("guestsStillPresent", () => {
  const entries = { alice: { username: "alice" } } as any;
  const old = (meta: object) => ({ createdAt: 0, entries, meta }) as any;

  it("keeps everything after another failure and for a list without IDs", () => {
    expect(guestsStillPresent(new Error("x"), old({ valueIds: { alice: 1 } }))).toBeUndefined();
    expect(guestsStillPresent(new NoUsableGuestError(1, new Set([9])), old({}))).toBeUndefined();
  });

  it("keeps the guests whose record still exists", () => {
    expect(guestsStillPresent(new NoUsableGuestError(1, new Set([1])), old({ valueIds: { alice: 1 } }))).toEqual(entries);
    expect(guestsStillPresent(new NoUsableGuestError(1, new Set([9])), old({ valueIds: { alice: 1 } }))).toEqual({});
  });
});

it("meta.valueIds uses the names as logins look them up", async () => {
  const client = makeClient({ values: [{ ...guest(" Alice "), id: 5 }] });
  const loaded = await loadGuestsSnapshot(client as any, { warn: vi.fn(), error: vi.fn(), info: vi.fn() } as any, { vlansRequired: false } as any);
  expect(loaded.meta).toEqual({ valueIds: { alice: 5 } });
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
    await expect(loadGuestsSnapshot(makeClient({ categories: [] }), makeLogger(), noRules)).rejects.toThrow(
      'ct-guests: GET /custommodules/9/customdatacategories: category "guests" not found'
    );
  });

  it("fails when the extension is not installed", async () => {
    await expect(loadGuestsSnapshot(makeClient({ module: new Error("socket hang up") }), makeLogger(), noRules)).rejects.toThrow(
      "ct-guests: GET /custommodules/ctradius: socket hang up"
    );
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

describe("loadGuestsSnapshot guests without a VLAN", () => {
  const optional = { allowedVlans: [40], vlansRequired: false };
  const lines = (logger: any) => logger.info.mock.calls.map((c: any[]) => c.join(" ")).filter((m: string) => m.includes("without a VLAN"));

  it("names them in one line when VLANs are optional", async () => {
    const logger = makeLogger();
    const values = [
      guest("anna"),
      guest("nullvlan", { assignedVlan: null }),
      guest("forever", { valid: { from: "2025-01-01T00:00:00Z", to: null } }),
      guest("vlan40", { assignedVlan: 40 }),
      guest("expired", { valid: { from: "2025-01-01T00:00:00Z", to: "2025-01-02T00:00:00Z" } })
    ];
    await loadGuestsSnapshot(makeClient({ values }), logger, optional);
    expect(lines(logger)).toEqual(["3 guests without a VLAN (vlansRequired is false): anna, nullvlan, forever"]);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it.each([
    [[guest("anna")], ["1 guest without a VLAN (vlansRequired is false): anna"]],
    [[guest("expired", { valid: { from: "2025-01-01T00:00:00Z", to: "2025-01-02T00:00:00Z" } })], []]
  ])("one guest, and only expired ones (%#)", async (values, expected) => {
    const logger = makeLogger();
    await loadGuestsSnapshot(makeClient({ values }), logger, optional);
    expect(lines(logger)).toEqual(expected);
  });

  it("logs nothing when every guest has a VLAN, VLAN 0 included", async () => {
    const logger = makeLogger();
    const values = [guest("zero", { assignedVlan: 0 }), guest("a", { assignedVlan: 40 })];
    await loadGuestsSnapshot(makeClient({ values }), logger, { allowedVlans: [0, 40], vlansRequired: false });
    expect(lines(logger)).toEqual([]);
  });

  it("leaves it to the warning per guest when VLANs are required", async () => {
    const logger = makeLogger();
    await loadGuestsSnapshot(makeClient({ values: [guest("anna")] }), logger, { allowedVlans: [40], vlansRequired: true });
    expect(lines(logger)).toEqual([]);
    expect(logger.warn).toHaveBeenCalledTimes(1);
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

  it("warns about a username that can't log in, not for an expired guest, and keeps the guest", async () => {
    const logger = makeLogger();
    const guest = (id: number, username: string, to = "2099-12-31T00:00:00Z") => ({
      id,
      value: JSON.stringify({ username, password: "Secret1!", valid: { from: "2025-01-01T00:00:00Z", to } })
    });
    const values = [guest(1, "gast-jörg"), guest(2, "gast a"), guest(3, "gast-b."), guest(4, "gast@c"), guest(5, "alt d", "2025-02-01T00:00:00Z"), guest(6, "gast#40")];
    const { entries } = await loadGuestsSnapshot(makeClient({ values }), logger, noRules);
    const msgs = logger.warn.mock.calls.map((c: any[]) => c.join(" "));
    expect(msgs).toHaveLength(4);
    expect(msgs[0]).toMatch(/'gast a'.*characters.*cannot log in/);
    expect(msgs[1]).toMatch(/'gast-b\.'.*dot at the end/);
    expect(msgs[2]).toMatch(/'gast@c'.*domain/);
    expect(msgs[3]).toMatch(/'gast#40'.*separates a requested VLAN.*probably cannot log in/);
    expect(msgs.join()).not.toContain("Secret1!");
    expect(Object.keys(entries)).toHaveLength(6);
  });

  it("warns about a password of more than 256 characters, without logging it", async () => {
    const logger = makeLogger();
    const guest = (id: number, username: string, length: number) => ({
      id,
      value: JSON.stringify({ username, password: "p".repeat(length), valid: { from: "2025-01-01T00:00:00Z", to: "2099-12-31T00:00:00Z" } })
    });
    await loadGuestsSnapshot(makeClient({ values: [guest(1, "longest", 256), guest(2, "too-much", 257)] }), logger, noRules);
    const msgs = logger.warn.mock.calls.map((c: any[]) => JSON.stringify(c));
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toMatch(/too-much.*longer than 256 characters/);
    expect(msgs[0]).not.toContain("pppp");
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

// Every failure of the guest list's reads fails the refresh with step, method and path (spec 5.2), on the real
// client against the HTTPS fake.
describe("loadGuestsSnapshot against the HTTPS fake", () => {
  const TOKEN = "fake-token-guests";
  const CATEGORIES_PATH = "/custommodules/9/customdatacategories";
  const VALUES_PATH = "/custommodules/9/customdatacategories/4/customdatavalues";
  let serverOptions: { key: string; cert: string };
  let restore: () => void;
  let fake: FakeChurchTools;

  beforeAll(() => {
    const ca = makeTestCa();
    restore = trustTestCa(ca.caPem);
    serverOptions = ca.serverOptions(["127.0.0.1"]);
  });
  afterAll(() => restore());
  beforeEach(async () => {
    fake = await FakeChurchTools.start({ caServer: serverOptions, token: TOKEN });
  });
  afterEach(() => fake.stop());

  const withGuests = () => {
    fake.addModule("ctradius", 9);
    fake.addCategory(9, { id: 3, shorty: "settings", name: "settings" });
    fake.addCategory(9, { id: 4, shorty: "guests", name: "guests" });
    fake.setValues(9, 4, [guest("alice")]);
  };
  const load = () => loadGuestsSnapshot(createChurchToolsClient(fake.url, TOKEN, 5_000), makeLogger(), noRules);

  it("loads the guests", async () => {
    withGuests();
    expect(Object.keys((await load()).entries)).toEqual(["alice"]);
  });

  it("a missing module fails the refresh", async () => {
    await expect(load()).rejects.toThrow(/^ct-guests: GET \/custommodules\/ctradius: module not found$/);
  });

  it("a missing guests category fails the refresh", async () => {
    fake.addModule("ctradius", 9);
    fake.addCategory(9, { id: 3, shorty: "settings", name: "settings" });
    await expect(load()).rejects.toThrow(new RegExp(`^ct-guests: GET ${CATEGORIES_PATH}: category "guests" not found$`));
  });

  it("403 on the guest values fails the refresh", async () => {
    withGuests();
    fake.forceStatus(VALUES_PATH, 403);
    await expect(load()).rejects.toThrow(new RegExp(`^ct-guests: GET ${VALUES_PATH}: ChurchTools answered 403`));
  });

  it("500 on the categories fails the refresh", async () => {
    withGuests();
    fake.forceStatus(CATEGORIES_PATH, 500);
    await expect(load()).rejects.toThrow(new RegExp(`^ct-guests: GET ${CATEGORIES_PATH}: ChurchTools answered 500`));
  });
});
