import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync, unlinkSync, existsSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import pino from "pino";
import { SnapshotCache, type SnapshotCacheOptions, type SnapshotLoad } from "../../../src/core/cache/SnapshotCache.js";
import { createChurchToolsClient } from "../../../src/core/churchtoolsSetup.js";
import { FakeChurchTools } from "../../fakes/FakeChurchTools.js";
import { makeTestCa, trustTestCa } from "../../fakes/testCa.js";
import { startLoginBudget } from "../../../src/core/cache/LoginRefreshLimits.js";

const SEC = 1000;

describe("SnapshotCache", () => {
  let dir: string;
  let cachePath: string;
  let t: number;
  let logger: { error: ReturnType<typeof vi.fn>; warn: ReturnType<typeof vi.fn>; info: ReturnType<typeof vi.fn>; debug: ReturnType<typeof vi.fn> };
  const caches: SnapshotCache<number>[] = [];

  function make(
    load: () => Promise<SnapshotLoad<number>>,
    extra: Partial<SnapshotCacheOptions<number>> = {}
  ): SnapshotCache<number> {
    const cache = new SnapshotCache<number>({
      cachePath,
      load,
      unknownTtlMs: 900_000,
      maxAgeMs: 3_600_000,
      logger: logger as unknown as pino.Logger,
      now: () => t,
      ...extra
    });
    caches.push(cache);
    return cache;
  }

  const anna = () => vi.fn(async (): Promise<SnapshotLoad<number>> => ({ entries: { anna: 1 } }));

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ct-snapshot-"));
    cachePath = join(dir, "cache.sqlite");
    t = 1_800_000_000_000;
    logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() };
  });

  afterEach(async () => {
    await Promise.all(caches.splice(0).map(c => c.close()));
    rmSync(dir, { recursive: true, force: true });
  });

  it("known name: one load, then no load", async () => {
    const load = anna();
    const cache = make(load);
    expect(await cache.lookup("Anna ")).toBe(1);
    expect(load).toHaveBeenCalledTimes(1);
    expect(await cache.lookup("anna")).toBe(1);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("unknown name is marked for 900 s", async () => {
    const load = anna();
    const cache = make(load);
    await cache.refresh(); // initial load
    expect(await cache.lookup("bob")).toBeUndefined();
    expect(load).toHaveBeenCalledTimes(2); // initial + refresh on miss

    t += 899 * SEC;
    expect(await cache.lookup("bob")).toBeUndefined();
    expect(load).toHaveBeenCalledTimes(2);

    t += 2 * SEC; // +901 s
    expect(await cache.lookup("bob")).toBeUndefined();
    expect(load).toHaveBeenCalledTimes(3);
  });

  it("skipRefreshOnMiss suppresses the refresh and doesn't mark", async () => {
    const load = anna();
    let skipGuests = true;
    const cache = make(load, { skipRefreshOnMiss: n => skipGuests && n.startsWith("guest-") });
    expect(await cache.lookup("anna")).toBe(1);
    expect(await cache.lookup("Guest-X")).toBeUndefined();
    expect(load).toHaveBeenCalledTimes(1);

    skipGuests = false;
    expect(await cache.lookup("guest-x")).toBeUndefined();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("skipRefreshOnMiss gets the normalized name and the snapshot", async () => {
    const skip = vi.fn(() => true);
    const cache = make(async () => ({ entries: { anna: 1 }, meta: { prefix: "guest-" } }), { skipRefreshOnMiss: skip });
    await cache.lookup(" GUEST-1 ");
    expect(skip).toHaveBeenCalledWith("guest-1", expect.objectContaining({ meta: { prefix: "guest-" }, createdAt: t }));
  });

  it("stale snapshot triggers a refresh", async () => {
    const load = anna();
    const cache = make(load);
    await cache.lookup("anna");
    t += 3601 * SEC;
    expect(await cache.lookup("anna")).toBe(1);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("failed refresh on a stale snapshot keeps the old one and logs error", async () => {
    const load = anna();
    const cache = make(load);
    await cache.lookup("anna");
    load.mockRejectedValue(new Error("ChurchTools unreachable"));
    t += 3601 * SEC;
    expect(await cache.lookup("anna")).toBe(1);
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ snapshotAgeMinutes: 60 }),
      "Refresh failed; using the old snapshot from 60 minutes ago"
    );
    // item 7: this process's own refresh failed, so no "another refresh is still running"
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain("Another refresh");
  });

  it("refresh keeps the old snapshot when ChurchTools times out", async () => {
    const SENTINEL = "SENTINEL-ct-token-7f3a";
    const ca = makeTestCa();
    const restore = trustTestCa(ca.caPem);
    const fake = await FakeChurchTools.start({ caServer: ca.serverOptions(["127.0.0.1"]), token: SENTINEL });
    try {
      fake.addPerson({ id: 1, username: "anna" });
      const client = createChurchToolsClient(fake.url, SENTINEL, 200);
      const cache = make(async () => {
        const res = (await client.get("/persons")) as { data?: unknown };
        return { entries: { anna: JSON.stringify(res).length } };
      });
      await cache.refresh();
      const before = (await cache.readSnapshot())?.entries;
      expect(before?.anna).toBeGreaterThan(0);

      fake.stall("/persons");
      t += 3601 * SEC;
      expect(await cache.lookup("anna")).toBe(before!.anna);
      expect((await cache.readSnapshot())?.entries).toEqual(before);
      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ snapshotAgeMinutes: 60 }),
        "Refresh failed; using the old snapshot from 60 minutes ago"
      );
      const logged = JSON.stringify(logger.error.mock.calls);
      expect(logged).toContain("Refresh failed");
      expect(logged).toContain("ETIMEDOUT");
      expect(logged).not.toContain(SENTINEL);
      expect(logged).not.toMatch(/Login /);
    } finally {
      await fake.stop();
      restore();
    }
  });

  it("failed first refresh with no snapshot rethrows", async () => {
    const load = vi.fn(async (): Promise<SnapshotLoad<number>> => {
      throw new Error("ChurchTools unreachable");
    });
    const cache = make(load);
    await expect(cache.lookup("anna")).rejects.toThrow("ChurchTools unreachable");
  });

  it("failed refresh keeps the old snapshot", async () => {
    const load = anna();
    const cache = make(load);
    await cache.refresh();
    load.mockRejectedValue(new Error("boom"));
    await expect(cache.refresh()).rejects.toThrow("boom");
    expect((await cache.readSnapshot())?.entries).toEqual({ anna: 1 });
  });

  it("refresh writes createdAt, entries with normalized keys, and meta", async () => {
    const cache = make(async () => ({ entries: { " Anna": 1 }, meta: { prefix: "g-" } }));
    await cache.refresh();
    expect(await cache.readSnapshot()).toEqual({ createdAt: t, entries: { anna: 1 }, meta: { prefix: "g-" } });
  });

  it("refresh clears unknown marks of names now present", async () => {
    const load = anna();
    const cache = make(load);
    await cache.refresh(); // initial load
    expect(await cache.lookup("bob")).toBeUndefined(); // marks bob
    expect(load).toHaveBeenCalledTimes(2);

    load.mockResolvedValue({ entries: { anna: 1, bob: 2 } });
    await cache.refresh();
    expect(load).toHaveBeenCalledTimes(3);
    expect(await cache.lookup("bob")).toBe(2);
    expect(load).toHaveBeenCalledTimes(3);
  });

  it("a miss right after the first load doesn't load twice, and marks", async () => {
    const load = anna();
    const cache = make(load);
    expect(await cache.lookup("bob")).toBeUndefined();
    expect(load).toHaveBeenCalledTimes(1);
    expect(await cache.lookup("bob")).toBeUndefined();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("names like prototype keys are not entries", async () => {
    const load = anna();
    const cache = make(load);
    expect(await cache.lookup("constructor")).toBeUndefined();
  });

  it("two caches on one file: one load, both see the result", async () => {
    const loadA = vi.fn(
      () => new Promise<SnapshotLoad<number>>(resolve => setTimeout(() => resolve({ entries: { anna: 1 } }), 200))
    );
    const loadB = vi.fn(
      () => new Promise<SnapshotLoad<number>>(resolve => setTimeout(() => resolve({ entries: { anna: 1 } }), 200))
    );
    const a = make(loadA);
    const b = make(loadB);
    expect(await Promise.all([a.lookup("anna"), b.lookup("anna")])).toEqual([1, 1]);
    expect(loadA.mock.calls.length + loadB.mock.calls.length).toBe(1);
  });

  it("lock wait running out returns undefined without marking", async () => {
    const load = anna();
    const cache = make(load, { lockWaitMs: 300 });
    await cache.lookup("anna");
    const lockPath = `${cachePath}.lock`;
    writeFileSync(lockPath, JSON.stringify({ pid: 1, time: Date.now() }));

    expect(await cache.lookup("bob")).toBeUndefined();
    expect(load).toHaveBeenCalledTimes(1);

    // not marked: once the lock is gone, the next lookup refreshes
    unlinkSync(lockPath);
    expect(await cache.lookup("bob")).toBeUndefined();
    expect(load).toHaveBeenCalledTimes(2);
  });

  const hasMark = async (cache: SnapshotCache<number>, name: string) =>
    (await (cache as any).store.get("unknown:" + name)) !== undefined;
  const never = () => new Promise<SnapshotLoad<number>>(() => {});

  describe("failure backoff (item 1a)", () => {
    it("after a failed refresh, logins don't refresh for 5 minutes but still log the stale age", async () => {
      const load = anna();
      const cache = make(load);
      await cache.refresh();
      load.mockRejectedValue(new Error("ChurchTools unreachable"));
      t += 3601 * SEC;
      expect(await cache.lookup("anna")).toBe(1);
      expect(load).toHaveBeenCalledTimes(2);

      logger.error.mockClear();
      t += 240 * SEC;
      expect(await cache.lookup("anna")).toBe(1);
      expect(load).toHaveBeenCalledTimes(2); // in backoff: no refresh
      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ snapshotAgeMinutes: 64 }),
        "Refresh failed; using the old snapshot from 64 minutes ago"
      );

      t += 61 * SEC; // 301 s after the failure
      expect(await cache.lookup("anna")).toBe(1);
      expect(load).toHaveBeenCalledTimes(3);
    });

    it("the backoff is stored in the cache file (another process sees it)", async () => {
      const load = anna();
      const a = make(load);
      await a.refresh();
      load.mockRejectedValue(new Error("down"));
      t += 3601 * SEC;
      await a.lookup("anna");
      const loadB = anna();
      const b = make(loadB);
      expect(await b.lookup("anna")).toBe(1);
      expect(loadB).not.toHaveBeenCalled();
    });

    it("an unknown name during the backoff: no refresh, no mark", async () => {
      const load = anna();
      const cache = make(load);
      await cache.refresh();
      load.mockRejectedValueOnce(new Error("down"));
      expect(await cache.lookup("bob")).toBeUndefined();
      expect(await cache.lookup("carl")).toBeUndefined();
      expect(load).toHaveBeenCalledTimes(2);
      expect(await hasMark(cache, "carl")).toBe(false);
    });

    it("the job ignores the backoff, and a successful refresh ends it", async () => {
      const load = anna();
      const cache = make(load);
      await cache.refresh();
      load.mockRejectedValueOnce(new Error("down"));
      expect(await cache.lookup("bob")).toBeUndefined();
      t += SEC;
      await cache.refresh();
      expect(load).toHaveBeenCalledTimes(3);
      expect(await cache.lookup("dora")).toBeUndefined();
      expect(load).toHaveBeenCalledTimes(4); // backoff cleared by the job's success
    });

    it("no snapshot during the backoff: throws without loading", async () => {
      const load = vi.fn(async (): Promise<SnapshotLoad<number>> => { throw new Error("down"); });
      const cache = make(load);
      await expect(cache.lookup("anna")).rejects.toThrow("down");
      await expect(cache.lookup("anna")).rejects.toThrow(/failed .* ago/);
      expect(load).toHaveBeenCalledTimes(1);
    });
  });

  describe("login deadline (item 1b)", () => {
    it("a login refresh that runs past the deadline counts as failed and releases the lock", async () => {
      const load = anna();
      const cache = make(load, { loginDeadlineMs: 50 });
      await cache.refresh();
      load.mockImplementation(never);
      t += 3601 * SEC;
      expect(await cache.lookup("anna")).toBe(1);
      expect(existsSync(`${cachePath}.lock`)).toBe(false);
      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ snapshotAgeMinutes: 60 }),
        expect.stringContaining("Refresh failed")
      );
      expect(logger.error.mock.calls[0][0].err.message).toContain("50 ms");
      await cache.lookup("anna");
      expect(load).toHaveBeenCalledTimes(2); // in backoff now
    });

    it("an unknown name whose refresh runs past the deadline: undefined, no mark", async () => {
      const load = anna();
      const cache = make(load, { loginDeadlineMs: 50 });
      await cache.refresh();
      load.mockImplementation(never);
      expect(await cache.lookup("bob")).toBeUndefined();
      expect(await hasMark(cache, "bob")).toBe(false);
    });

    it("all refreshes of one login share one budget (ct-groups and ct-guests together)", async () => {
      const load = anna();
      const cache = make(load);
      await cache.refresh();
      load.mockImplementation(never);
      t += 3601 * SEC;
      startLoginBudget(80);
      try {
        const started = Date.now();
        expect(await cache.lookup("anna")).toBe(1);
        expect(Date.now() - started).toBeLessThan(1000);
        expect(logger.error.mock.calls[0][0].err.message).toMatch(/took longer than \d+ ms/);
      } finally {
        startLoginBudget(undefined);
      }
    });

    it("an exhausted budget skips the refresh without recording a failure", async () => {
      const load = anna();
      const cache = make(load);
      await cache.refresh();
      startLoginBudget(0);
      try {
        expect(await cache.lookup("bob")).toBeUndefined();
        expect(load).toHaveBeenCalledTimes(1);
      } finally {
        startLoginBudget(undefined);
      }
      expect(await cache.lookup("bob")).toBeUndefined();
      expect(load).toHaveBeenCalledTimes(2); // no backoff was recorded
    });

    it("the job has no login deadline", async () => {
      const cache = make(
        () => new Promise(resolve => setTimeout(() => resolve({ entries: { anna: 1 } }), 120)),
        { loginDeadlineMs: 50 }
      );
      await cache.refresh();
      expect((await cache.readSnapshot())?.entries).toEqual({ anna: 1 });
    });
  });

  describe("waiting for another refresh (item 2)", () => {
    const lockPath = () => `${cachePath}.lock`;
    const foreignLock = () => writeFileSync(lockPath(), JSON.stringify({ pid: 1, time: Date.now(), token: "x" }));

    it("job: another refresh produced a newer snapshot -> success without its own load", async () => {
      const slow = vi.fn(
        () => new Promise<SnapshotLoad<number>>(resolve => setTimeout(() => resolve({ entries: { anna: 1, bob: 2 } }), 150))
      );
      const a = make(anna());
      await a.refresh();
      t += SEC;
      const b = make(slow);
      const c = make(anna());
      const first = b.refresh();
      while (!existsSync(lockPath())) await new Promise(r => setTimeout(r, 5));
      await c.refresh();
      await first;
      expect(slow).toHaveBeenCalledTimes(1);
      expect((await c.readSnapshot())?.entries).toEqual({ anna: 1, bob: 2 });
    });

    it("job: the other holder gave up without a newer snapshot -> runs its own refresh", async () => {
      const load = anna();
      const cache = make(load, { jobLockWaitMs: 2000 });
      await cache.refresh();
      t += SEC;
      foreignLock();
      setTimeout(() => unlinkSync(lockPath()), 100);
      await cache.refresh();
      expect(load).toHaveBeenCalledTimes(2);
      expect((await cache.readSnapshot())?.createdAt).toBe(t);
    });

    it("job: the lock wait running out rejects", async () => {
      const load = anna();
      const cache = make(load, { jobLockWaitMs: 200 });
      await cache.refresh();
      foreignLock();
      await expect(cache.refresh()).rejects.toThrow(/still running/);
      expect(load).toHaveBeenCalledTimes(1);
    });

    it("job uses a long lock wait by default (longer than the login's)", async () => {
      const load = anna();
      const cache = make(load, { lockWaitMs: 100 });
      await cache.refresh();
      t += SEC;
      foreignLock();
      setTimeout(() => unlinkSync(lockPath()), 400);
      await cache.refresh();
      expect(load).toHaveBeenCalledTimes(2);
    });

    it("login: the other holder gave up without a newer snapshot -> undefined, no mark, no load", async () => {
      const load = anna();
      const cache = make(load, { lockWaitMs: 2000 });
      await cache.refresh();
      foreignLock();
      setTimeout(() => unlinkSync(lockPath()), 100);
      expect(await cache.lookup("bob")).toBeUndefined();
      expect(load).toHaveBeenCalledTimes(1);
      expect(await hasMark(cache, "bob")).toBe(false);
      expect(await cache.lookup("bob")).toBeUndefined();
      expect(load).toHaveBeenCalledTimes(2);
    });

    it("login on a stale snapshot: the other holder gave up -> old snapshot, error with the age", async () => {
      const load = anna();
      const cache = make(load, { lockWaitMs: 2000 });
      await cache.refresh();
      t += 3601 * SEC;
      foreignLock();
      setTimeout(() => unlinkSync(lockPath()), 100);
      expect(await cache.lookup("anna")).toBe(1);
      expect(load).toHaveBeenCalledTimes(1);
      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ snapshotAgeMinutes: 60 }),
        "Refresh failed; using the old snapshot from 60 minutes ago"
      );
    });
  });

  describe("failed refreshes never mark (item 8)", () => {
    it("miss refresh rejects -> undefined, error logged, no mark", async () => {
      const load = anna();
      const cache = make(load);
      await cache.refresh();
      load.mockRejectedValueOnce(new Error("boom"));
      expect(await cache.lookup("bob")).toBeUndefined();
      expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ err: expect.any(Error) }), 'Refresh for unknown name "bob" failed');
      expect(await hasMark(cache, "bob")).toBe(false);
    });

    it("stale refresh failed, then a miss -> undefined, no mark", async () => {
      const load = anna();
      const cache = make(load);
      await cache.refresh();
      load.mockRejectedValueOnce(new Error("boom"));
      t += 3601 * SEC;
      expect(await cache.lookup("bob")).toBeUndefined();
      expect(load).toHaveBeenCalledTimes(2);
      expect(await hasMark(cache, "bob")).toBe(false);
    });
  });

  it("isCurrent false makes the snapshot count as stale (item 4)", async () => {
    const load = vi.fn(async (): Promise<SnapshotLoad<number>> => ({ entries: { anna: 1 }, meta: { v: 1 } }));
    await make(load).refresh();
    const cache = make(load, { isCurrent: snap => snap.meta.v === 2 });
    load.mockResolvedValue({ entries: { anna: 1 }, meta: { v: 2 } });
    expect(await cache.lookup("anna")).toBe(1);
    expect(load).toHaveBeenCalledTimes(2);
    expect(await cache.lookup("anna")).toBe(1);
    expect(load).toHaveBeenCalledTimes(2);
  });
  it("a failed refresh logs no request headers: an axios error's token stays out of the log", async () => {
    // axios errors carry the request config, and ChurchTools' token is in its Authorization header
    const axiosError = Object.assign(new Error("socket hang up"), {
      code: "ECONNRESET",
      config: { headers: { Authorization: "Login token-that-must-not-be-logged" } },
      request: { _header: "GET /api/persons\r\nAuthorization: Login token-that-must-not-be-logged\r\n" }
    });
    const lines: string[] = [];
    const real = pino({ level: "info" }, { write: (l: string) => void lines.push(l) });
    const load = anna();
    const cache = make(load, { logger: real });
    await cache.refresh();
    load.mockRejectedValueOnce(axiosError);
    expect(await cache.lookup("bob")).toBeUndefined(); // miss path
    load.mockRejectedValueOnce(axiosError);
    t += 3601 * SEC;
    await new SnapshotCache<number>({ cachePath, load, unknownTtlMs: 1, maxAgeMs: 3_600_000, logger: real, now: () => t, failureBackoffMs: 0 })
      .lookup("anna"); // stale use path
    const out = lines.join("");
    expect(out).toContain("Refresh for unknown name");
    expect(out).toContain("using the old snapshot");
    expect(out).toContain("socket hang up");
    expect(out).toContain("ECONNRESET");
    expect(out).not.toContain("token-that-must-not-be-logged");
  });
});
