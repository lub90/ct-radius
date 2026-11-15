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

const makeLogger = () => ({ warn: vi.fn(), info: vi.fn(), error: vi.fn() }) as any;

describe("loadGuestsSnapshot", () => {
  it("keys guests by trimmed lower-case username and parses dates", async () => {
    const snap = await loadGuestsSnapshot(makeClient({ values: [guest("Alice"), guest("bob")] }), makeLogger());
    expect(Object.keys(snap.entries).sort()).toEqual(["alice", "bob"]);
    expect(snap.entries["alice"]!.valid.to).toBeInstanceOf(Date);
  });

  it("accepts an empty guest list", async () => {
    const snap = await loadGuestsSnapshot(makeClient({ values: [] }), makeLogger());
    expect(snap.entries).toEqual({});
  });

  it("fails when an entry is invalid", async () => {
    const bad = { id: 2, value: JSON.stringify({ username: "x" }) };
    await expect(loadGuestsSnapshot(makeClient({ values: [guest("a"), bad] }), makeLogger())).rejects.toThrow(/validation failed/);
  });

  it("fails when an entry is not JSON", async () => {
    await expect(loadGuestsSnapshot(makeClient({ values: [{ id: 1, value: "{nope" }] }), makeLogger())).rejects.toThrow(/Failed to parse/);
  });

  it("fails when the guests category is missing", async () => {
    await expect(loadGuestsSnapshot(makeClient({ categories: [] }), makeLogger())).rejects.toThrow(/guest data/);
  });

  it("fails when the extension is not installed", async () => {
    await expect(loadGuestsSnapshot(makeClient({ module: new Error("HTTP 404") }), makeLogger())).rejects.toThrow(/guest data/);
  });

  it("drops both guests of a duplicate username with a warning", async () => {
    const logger = makeLogger();
    const snap = await loadGuestsSnapshot(
      makeClient({ values: [guest("Dup"), guest("dup "), guest("ok")] }),
      logger
    );
    expect(Object.keys(snap.entries)).toEqual(["ok"]);
    expect(logger.warn).toHaveBeenCalledWith({ username: "dup" }, expect.stringContaining("ignored"));
  });
});
