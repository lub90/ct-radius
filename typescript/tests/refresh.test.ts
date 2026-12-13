import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { runRefresh } from "../src/refresh.js";
import { CtAuthProvider } from "../src/core/CtAuthProvider.js";

vi.mock("../src/core/CtAuthProvider.js");

const container = vi.hoisted(() => ({ inside: false }));
vi.mock("../src/cachePaths.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/cachePaths.js")>();
  return {
    ...real,
    checkCachePaths: (paths: { module: string; path: string }[], logger: any) => real.checkCachePaths(paths, logger, container.inside),
  };
});

describe("runRefresh", () => {
  const refreshAll = vi.fn();
  const cachePaths = vi.fn();

  beforeEach(() => {
    refreshAll.mockReset();
    cachePaths.mockReset().mockReturnValue([
      { module: "ct-groups", path: "/ct-radius/cache/ct-groups.sqlite" },
      { module: "ct-guests", path: "/ct-radius/cache/ct-guests.sqlite" },
    ]);
    vi.mocked(CtAuthProvider).mockClear();
    vi.mocked(CtAuthProvider).mockImplementation(function () {
      return { refreshAll, cachePaths } as unknown as CtAuthProvider;
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("returns 0 when every module refreshed", async () => {
    refreshAll.mockResolvedValue([
      { module: "ct-groups", ok: true },
      { module: "ct-guests", ok: true },
    ]);
    const dir = mkdtempSync(join(tmpdir(), "ct-refresh-env-"));
    const env = join(dir, ".env");
    writeFileSync(env, "");
    try {
      expect(await runRefresh(["--config", "c.json", "--env", env])).toBe(0);
      expect(CtAuthProvider).toHaveBeenCalledWith("c.json", env, expect.any(Object), { requestTimeoutMs: 30000 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("returns 1 when a module fails", async () => {
    refreshAll.mockResolvedValue([
      { module: "ct-groups", ok: false, error: "boom" },
      { module: "ct-guests", ok: true },
    ]);
    expect(await runRefresh(["--config", "c.json"])).toBe(1);
  });

  it("returns 1 when the provider cannot be built", async () => {
    vi.mocked(CtAuthProvider).mockImplementation(function () {
      throw new Error("bad config");
    });
    expect(await runRefresh(["--config", "c.json"])).toBe(1);
  });

  it("returns 1 when --config is missing", async () => {
    expect(await runRefresh([])).toBe(1);
    expect(CtAuthProvider).not.toHaveBeenCalled();
  });

  let logDir: string;
  const logFile = () => join(logDir, "refresh.log");
  const logged = () => readFileSync(logFile(), "utf8");
  beforeEach(() => {
    logDir = mkdtempSync(join(tmpdir(), "ct-refresh-log-"));
  });
  afterEach(() => {
    rmSync(logDir, { recursive: true, force: true });
  });

  it("fails fast when two modules share one cache path (item 10)", async () => {
    cachePaths.mockReturnValue([
      { module: "ct-groups", path: "/ct-radius/cache/shared.sqlite" },
      { module: "ct-guests", path: "/ct-radius/cache/../cache/shared.sqlite" },
    ]);
    expect(await runRefresh(["--config", "c.json", "--log", logFile()])).toBe(1);
    expect(refreshAll).not.toHaveBeenCalled();
    expect(logged()).toMatch(/ct-groups and ct-guests use the same cache file/);
  });

  it("warns when a cache path is not under /ct-radius/cache/ (item 10)", async () => {
    cachePaths.mockReturnValue([{ module: "ct-groups", path: "/ct-radius/ct-groups.sqlite" }]);
    refreshAll.mockResolvedValue([{ module: "ct-groups", ok: true }]);
    expect(await runRefresh(["--config", "c.json", "--log", logFile()])).toBe(0);
    expect(logged()).toMatch(/"level":"WARN".*ct-groups.*\/ct-radius\/cache\//);
  });

  it("in the container, a cache path outside /ct-radius/cache/ fails before any refresh", async () => {
    container.inside = true;
    try {
      cachePaths.mockReturnValue([{ module: "ct-groups", path: "/ct-radius/ct-groups.sqlite" }]);
      expect(await runRefresh(["--config", "c.json", "--log", logFile()])).toBe(1);
      expect(refreshAll).not.toHaveBeenCalled();
      expect(logged()).toMatch(/"level":"ERROR".*Cache file of ct-groups .*is not under \/ct-radius\/cache\//);
    } finally {
      container.inside = false;
    }
  });

  it("no warning for cache paths under /ct-radius/cache/", async () => {
    refreshAll.mockResolvedValue([{ module: "ct-groups", ok: true }]);
    await runRefresh(["--config", "c.json", "--log", logFile()]);
    expect(logged()).not.toContain('"level":"WARN"');
  });

  it("a missing --env file (an old refresh-now.sh) says to copy the new files, and loads nothing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ct-refresh-oldscript-"));
    const log = join(dir, "refresh.log");
    try {
      expect(await runRefresh(["--config", "c.json", "--env", "/no/such/dir/.env", "--log", log])).toBe(1);
      expect(CtAuthProvider).not.toHaveBeenCalled();
      const text = readFileSync(log, "utf8");
      expect(text).toContain("Env file not found at path: /no/such/dir/.env");
      expect(text).toContain("copy the new setup/refresh-now.sh and setup/docker-compose.yml");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
