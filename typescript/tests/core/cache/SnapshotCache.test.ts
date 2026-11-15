import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync, unlinkSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import type pino from "pino";
import { SnapshotCache, type SnapshotCacheOptions, type SnapshotLoad } from "../../../src/core/cache/SnapshotCache.js";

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
    expect(logger.error).toHaveBeenCalled();
    const logged = JSON.stringify(logger.error.mock.calls);
    expect(logged).toContain("60");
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
});
