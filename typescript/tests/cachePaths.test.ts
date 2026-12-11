// The cache file check of `refresh` and `health`: both containers share snapshots only under /ct-radius/cache/.
import { describe, it, expect, vi } from "vitest";
import { checkCachePaths, SHARED_CACHE_DIR } from "../src/cachePaths.js";

function logger() {
  return { warn: vi.fn() } as any;
}

describe("checkCachePaths", () => {
  it("the shared directory is /ct-radius/cache/", () => {
    expect(SHARED_CACHE_DIR).toBe("/ct-radius/cache/");
  });

  it("in the container, a cache file outside /ct-radius/cache/ is an error naming module and path", () => {
    const log = logger();
    expect(() => checkCachePaths([{ module: "ct-groups", path: "/ct-radius/ct-groups.sqlite" }], log, true)).toThrow(
      "Cache file of ct-groups (/ct-radius/ct-groups.sqlite) is not under /ct-radius/cache/; move it there in config.json (docs/setup.md, upgrade checklist)"
    );
  });

  it("outside the container it only warns", () => {
    const log = logger();
    expect(() => checkCachePaths([{ module: "ct-guests", path: "/tmp/x.sqlite" }], log, false)).not.toThrow();
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining("ct-guests"));
  });

  it("a path that only starts like the directory is outside it", () => {
    expect(() => checkCachePaths([{ module: "ct-groups", path: "/ct-radius/cache-old/x.sqlite" }], logger(), true)).toThrow(/not under/);
  });

  it("paths under /ct-radius/cache/ pass silently", () => {
    const log = logger();
    checkCachePaths([{ module: "ct-groups", path: "/ct-radius/cache/a.sqlite" }, { module: "ct-guests", path: "/ct-radius/cache/b.sqlite" }], log, true);
    expect(log.warn).not.toHaveBeenCalled();
  });

  it.each([true, false])("two modules on one file is an error (in container: %s)", (inContainer) => {
    expect(() =>
      checkCachePaths(
        [{ module: "ct-groups", path: "/ct-radius/cache/s.sqlite" }, { module: "ct-guests", path: "/ct-radius/cache/../cache/s.sqlite" }],
        logger(),
        inContainer
      )
    ).toThrow(/ct-groups and ct-guests use the same cache file/);
  });
});
