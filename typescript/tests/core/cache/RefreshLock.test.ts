import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync, existsSync, utimesSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { withRefreshLock, releaseHeldLocksSync, installLockReleaseOnSignals, STALE_LOCK_MS } from "../../../src/core/cache/RefreshLock.js";

describe("withRefreshLock", () => {
  let dir: string;
  let lockPath: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ct-lock-"));
    lockPath = join(dir, "cache.sqlite.lock");
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("runs fn when free", async () => {
    const result = await withRefreshLock(lockPath, 1000, async () => 42);
    expect(result).toEqual({ ran: true, result: 42 });
    expect(existsSync(lockPath)).toBe(false);
  });

  it("second caller waits and gets ran:false", async () => {
    let release!: () => void;
    const held = new Promise<void>(resolve => (release = resolve));
    const first = withRefreshLock(lockPath, 1000, async () => {
      await held;
      return "first";
    });
    // let the first caller take the lock
    while (!existsSync(lockPath)) await new Promise(r => setTimeout(r, 5));

    const fn2 = vi.fn(async () => "second");
    const second = withRefreshLock(lockPath, 2000, fn2);
    setTimeout(release, 150);

    expect(await first).toEqual({ ran: true, result: "first" });
    expect(await second).toMatchObject({ ran: false, timedOut: false });
    expect(fn2).not.toHaveBeenCalled();
  });

  it("wait running out gives ran:false with timedOut", async () => {
    writeFileSync(lockPath, JSON.stringify({ pid: 1, time: Date.now() }));
    const fn = vi.fn(async () => 1);
    const started = Date.now();
    const result = await withRefreshLock(lockPath, 250, fn);
    expect(result).toEqual({ ran: false, timedOut: true });
    expect(Date.now() - started).toBeGreaterThanOrEqual(240);
    expect(fn).not.toHaveBeenCalled();
    expect(existsSync(lockPath)).toBe(true);
  });

  it("stale lock (mtime older than 10 s) is taken over", async () => {
    expect(STALE_LOCK_MS).toBe(10_000);
    writeFileSync(lockPath, JSON.stringify({ pid: 1, time: Date.now() }));
    const old = (Date.now() - 11_000) / 1000;
    utimesSync(lockPath, old, old);
    const result = await withRefreshLock(lockPath, 1000, async () => "mine");
    expect(result).toEqual({ ran: true, result: "mine" });
    expect(existsSync(lockPath)).toBe(false);
  });

  it("lock released after fn throws", async () => {
    await expect(
      withRefreshLock(lockPath, 1000, async () => {
        throw new Error("boom");
      })
    ).rejects.toThrow("boom");
    expect(existsSync(lockPath)).toBe(false);
    expect(await withRefreshLock(lockPath, 1000, async () => 1)).toEqual({ ran: true, result: 1 });
  });

  it("a lock touched recently is not stale, whatever its content says", async () => {
    writeFileSync(lockPath, JSON.stringify({ pid: 1, time: Date.now() - 61_000 }));
    const fn = vi.fn(async () => 1);
    expect(await withRefreshLock(lockPath, 150, fn)).toEqual({ ran: false, timedOut: true });
    expect(fn).not.toHaveBeenCalled();
  });

  it("the holder's heartbeat keeps a long refresh's lock from going stale", async () => {
    const timing = { heartbeatMs: 30, staleMs: 150 };
    let release!: () => void;
    const held = new Promise<void>(resolve => (release = resolve));
    const first = withRefreshLock(lockPath, 1000, async () => { await held; return "first"; }, timing);
    while (!existsSync(lockPath)) await new Promise(r => setTimeout(r, 5));
    await new Promise(r => setTimeout(r, 300)); // twice the stale age: only the heartbeat keeps it fresh

    const fn2 = vi.fn(async () => "second");
    const second = withRefreshLock(lockPath, 2000, fn2, timing);
    setTimeout(release, 50);
    expect(await first).toEqual({ ran: true, result: "first" });
    expect(await second).toMatchObject({ ran: false, timedOut: false });
    expect(fn2).not.toHaveBeenCalled();
  });

  it("a waiter stops waiting once the holder's lock goes stale (holder killed)", async () => {
    writeFileSync(lockPath, JSON.stringify({ pid: 1, time: Date.now() }));
    const started = Date.now();
    const result = await withRefreshLock(lockPath, 3000, async () => 1, { heartbeatMs: 30, staleMs: 200 });
    expect(result).toEqual({ ran: false, timedOut: false });
    expect(Date.now() - started).toBeLessThan(1500);
  });

  it("releaseHeldLocksSync removes this process's held lock, not someone else's", async () => {
    const other = join(dir, "other.lock");
    writeFileSync(other, JSON.stringify({ pid: 1, time: Date.now(), token: "foreign" }));
    await withRefreshLock(lockPath, 1000, async () => {
      expect(existsSync(lockPath)).toBe(true);
      releaseHeldLocksSync();
      expect(existsSync(lockPath)).toBe(false);
    });
    releaseHeldLocksSync();
    expect(existsSync(other)).toBe(true);
  });

  it("the signal handler releases the held lock and exits 143 on SIGTERM", async () => {
    const handlers = new Map<string, () => void>();
    const once = vi.spyOn(process, "once").mockImplementation(((event: string, fn: () => void) => {
      handlers.set(event, fn);
      return process;
    }) as any);
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as any);
    try {
      installLockReleaseOnSignals();
      installLockReleaseOnSignals(); // once only
      expect([...handlers.keys()].sort()).toEqual(["SIGINT", "SIGTERM"]);
      expect(once).toHaveBeenCalledTimes(2);
      await withRefreshLock(lockPath, 1000, async () => {
        handlers.get("SIGTERM")!();
        expect(existsSync(lockPath)).toBe(false);
      });
      expect(exit).toHaveBeenCalledWith(143);
    } finally {
      once.mockRestore();
      exit.mockRestore();
    }
  });
});
