import { describe, it, expect, vi, afterEach } from "vitest";
import { tmpdir } from "os";
import { mkdtempSync, rmSync } from "fs";
import { join } from "path";
import { randomUUID } from "crypto";
import Keyv from "keyv";
import KeyvSqlite from "@keyv/sqlite";
import { CtGuestsModule } from "../../../../../src/core/modules/ct-guests/CtGuestsModule";
import { ChallengeResponse } from "../../../../../src/types/RadiusResponse";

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

const tempDirs: string[] = [];
const cfg = () => {
  const dir = mkdtempSync(join(tmpdir(), "ct-guests-"));
  tempDirs.push(dir);
  return { cachePath: join(dir, `${randomUUID()}.sqlite`), vlansRequired: false };
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("CtGuestsModule with the snapshot cache", () => {
  it("a new guest is not found by a login, only after the refresh job", async () => {
    const { client, state } = makeClient([guest("alice", "2025-01-01", "2099-12-31")]);
    const mod = new CtGuestsModule(client, cfg(), logger());
    expect(String(await mod.authorize({ username: "alice" } as any))).toBe('Cleartext-Password := "pw-alice"');

    state.values = [...state.values, guest("bob", "2025-01-01", "2099-12-31")];
    expect(await mod.authorize({ username: "Bob" } as any)).toBeNull();
    expect(state.fetches).toBe(1);

    await mod.refresh();
    const res: any = await mod.authorize({ username: "Bob" } as any);
    expect(res).toBeInstanceOf(ChallengeResponse);
    expect(String(res)).toBe('Cleartext-Password := "pw-bob"');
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

  it("an unknown guest loads only the first list, never again", async () => {
    const { client, state } = makeClient([guest("alice", "2025-01-01", "2099-12-31")]);
    const mod = new CtGuestsModule(client, cfg(), logger());
    expect(await mod.authorize({ username: "ghost" } as any)).toBeNull();
    expect(await mod.authorize({ username: "ghost" } as any)).toBeNull();
    expect(state.fetches).toBe(1);
  });

  it("a guest whose only record became invalid keeps the old data while the refresh fails", async () => {
    const { client, state } = makeClient([guest("alice", "2025-01-01", "2099-12-31")]);
    const mod = new CtGuestsModule(client, cfg(), logger());
    await mod.authorize({ username: "alice" } as any);

    state.values = [{ id: 1, value: JSON.stringify({ username: "broken" }) }];
    await expect(mod.refresh()).rejects.toThrow(/no valid guest record/); // the snapshot is kept
    const res: any = await mod.authorize({ username: "alice" } as any);
    expect(res).toBeInstanceOf(ChallengeResponse);
    expect(String(res)).toBe('Cleartext-Password := "pw-alice"');
  });

  it("validity is checked against now, not the refresh time", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-06-01T10:00:00Z"));
      const { client } = makeClient([guest("alice", "2026-01-01T00:00:00Z", "2026-06-01T12:00:00Z")]);
      const mod = new CtGuestsModule(client, cfg(), logger());
      expect(String(await mod.authorize({ username: "alice" } as any))).toBe('Cleartext-Password := "pw-alice"');

      vi.setSystemTime(new Date("2026-06-01T13:00:00Z"));
      expect(String(await mod.authorize({ username: "alice" } as any))).toBe("Auth-Type := Reject");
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
    expect(String(await reader.authorize({ username: "future" } as any))).toBe("Auth-Type := Reject");
    expect(String(await reader.authorize({ username: "past" } as any))).toBe("Auth-Type := Reject");
    expect(String(await reader.authorize({ username: "now" } as any))).toBe('Cleartext-Password := "pw-now"');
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
    expect(String(await mod.authorize({ username: "ok" } as any))).toBe('Cleartext-Password := "pw-ok"');
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.warn).toHaveBeenCalledWith({ username: "twin" }, "Guest username is used by several guests and is ignored");
  });

  it("refresh() reloads the list", async () => {
    const { client, state } = makeClient([guest("alice", "2025-01-01", "2099-12-31")]);
    const mod = new CtGuestsModule(client, cfg(), logger());
    await mod.refresh();
    expect(state.fetches).toBe(1);
  });

  it("hands on a guest's end date, with and without a VLAN, and none for a permanent guest", async () => {
    const value = (o: object) => ({ id: 1, value: JSON.stringify({ password: "pw", ...o }) });
    const to = "2099-12-31T00:00:00.000Z";
    const { client } = makeClient([
      value({ username: "a", valid: { from: "2025-01-01", to } }),
      value({ username: "b", valid: { from: "2025-01-01", to }, assignedVlan: 0 }),
      value({ username: "c", valid: { from: "2025-01-01", to: null } })
    ]);
    const mod = new CtGuestsModule(client, { ...cfg(), allowedVlans: [0] }, logger());
    const until = async (username: string) => ((await mod.authorize({ username } as any)) as ChallengeResponse).validUntil;
    expect(await until("a")).toEqual(new Date(to));
    expect(await until("b")).toEqual(new Date(to));
    expect(await until("c")).toBeUndefined();
  });

  describe("no usable record left", () => {
    const withId = (id: number, name: string) => ({ ...guest(name, "2025-01-01", "2099-12-31"), id });
    const broken = (id: number) => ({ id, value: "{nope" });

    it("deleted guests leave the list, guests whose record still exists stay", async () => {
      const { client, state } = makeClient([withId(1, "alice"), withId(2, "bob"), withId(3, "carol")]);
      const mod = new CtGuestsModule(client, cfg(), logger());
      await mod.refresh();
      state.values = [broken(2), broken(9)];
      await expect(mod.refresh()).rejects.toThrow(/no valid guest record among 2/);
      expect(await mod.authorize({ username: "alice" } as any)).toBeNull();
      expect(await mod.authorize({ username: "carol" } as any)).toBeNull();
      expect(String(await mod.authorize({ username: "bob" } as any))).toBe('Cleartext-Password := "pw-bob"');
    });

    it("all old guests are deleted: none of them stays", async () => {
      const { client, state } = makeClient([withId(1, "alice"), withId(2, "bob")]);
      const mod = new CtGuestsModule(client, cfg(), logger());
      await mod.refresh();
      state.values = [broken(9)];
      await expect(mod.refresh()).rejects.toThrow(/no valid guest record/);
      for (const username of ["alice", "bob"]) expect(await mod.authorize({ username } as any)).toBeNull();
    });

    it("any other failure keeps the whole list", async () => {
      const { client, state } = makeClient([withId(1, "alice")]);
      const mod = new CtGuestsModule(client, cfg(), logger());
      await mod.refresh();
      state.values = { data: [] } as any;
      await expect(mod.refresh()).rejects.toThrow();
      expect(await mod.authorize({ username: "alice" } as any)).toBeInstanceOf(ChallengeResponse);
    });

    it("a list from before the value IDs stays as it is", async () => {
      const { client, state } = makeClient([withId(1, "alice")]);
      const config = cfg();
      const mod = new CtGuestsModule(client, config, logger());
      await mod.refresh();
      const store = new Keyv({ store: new KeyvSqlite({ uri: "sqlite://" + config.cachePath }) });
      const old = (await store.get("snapshot")) as any;
      expect(old.meta).toEqual({ valueIds: { alice: 1 } });
      await store.set("snapshot", { ...old, meta: {} });
      state.values = [broken(9)];
      await expect(mod.refresh()).rejects.toThrow(/no valid guest record/);
      expect(await mod.authorize({ username: "alice" } as any)).toBeInstanceOf(ChallengeResponse);
      await store.disconnect();
    });
  });

  it("refuses a list older than rejectAfterSnapshotAgeSeconds when it can't be refreshed", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const { client, state } = makeClient([guest("alice", "2025-01-01", "2099-12-31")]);
      const mod = new CtGuestsModule(client, { ...cfg(), maxSnapshotAgeSeconds: 60, rejectAfterSnapshotAgeSeconds: 120 }, logger());
      await mod.refresh();
      state.values = null as any;
      vi.setSystemTime(Date.now() + 110_000);
      expect(await mod.authorize({ username: "alice" } as any)).toBeInstanceOf(ChallengeResponse);
      vi.setSystemTime(Date.now() + 11_000);
      await expect(mod.authorize({ username: "alice" } as any)).rejects.toThrow(/rejectAfterSnapshotAgeSeconds/);
    } finally {
      vi.useRealTimers();
    }
  });
});
