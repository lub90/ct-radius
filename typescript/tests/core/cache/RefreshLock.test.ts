import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync, existsSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { withRefreshLock } from "../../../src/core/cache/RefreshLock.js";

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

  it("stale lock is taken over", async () => {
    writeFileSync(lockPath, JSON.stringify({ pid: 1, time: Date.now() - 61_000 }));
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
});
