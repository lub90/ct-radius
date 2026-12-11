import { describe, it, expect, vi } from "vitest";
import { RefreshFailureRecord } from "../../../src/core/cache/LoginRefreshLimits.js";

describe("RefreshFailureRecord", () => {
  const logger = () => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() }) as any;

  it("clear is best effort: a failing store logs a warning instead of failing the refresh that just succeeded", async () => {
    const store = { get: vi.fn(), set: vi.fn(), delete: vi.fn().mockRejectedValue(new Error("SQLITE_BUSY")) } as any;
    const log = logger();
    await expect(new RefreshFailureRecord(store, log).clear()).resolves.toBeUndefined();
    expect(log.warn).toHaveBeenCalledTimes(1);
  });

  it("record is best effort too", async () => {
    const store = { get: vi.fn(), set: vi.fn().mockRejectedValue(new Error("SQLITE_FULL")), delete: vi.fn() } as any;
    const log = logger();
    await expect(new RefreshFailureRecord(store, log).record(1)).resolves.toBeUndefined();
    expect(log.warn).toHaveBeenCalledTimes(1);
  });
});
