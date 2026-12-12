import { describe, it, expect, beforeEach, vi } from "vitest";
import { CtAuthProvider } from "../../../src/core/CtAuthProvider.js";
import { Config } from "../../../src/core/Config.js";
import { moduleRegistry } from "../../../src/core/ModuleRegistry.js";
import { MockLogger } from "../../helpers/MockLogger.js";

vi.mock("../../../src/core/Config.js", () => ({ Config: vi.fn() }));
vi.mock("../../../src/core/ModuleRegistry.js", () => ({ moduleRegistry: {} }));
vi.mock("../../../src/core/churchtoolsSetup.js", () => ({
  createChurchToolsClient: vi.fn().mockReturnValue({}),
}));

function provider(factories: Record<string, any>, logger: MockLogger) {
  (Config as any).mockImplementation(function () {
    return {
      get: () => ({
        allowRequestedVlan: false,
        vlanSeparator: "#",
        modules: Object.keys(factories),
        backendConfig: { serverUrl: "https://example.com", apiToken: "t" },
      }),
    };
  });
  Object.assign(moduleRegistry, factories);
  return new CtAuthProvider("config.json", undefined, logger as any);
}

describe("CtAuthProvider.refreshAll", () => {
  beforeEach(() => {
    Object.keys(moduleRegistry).forEach((k) => delete moduleRegistry[k]);
  });

  it("runs the other modules after one fails and reports each", async () => {
    const logger = new MockLogger();
    const second = vi.fn().mockResolvedValue(undefined);
    const p = provider(
      {
        a: () => ({ name: "a", authorize: vi.fn(), refresh: vi.fn().mockRejectedValue(new Error("boom")) }),
        b: () => ({ name: "b", authorize: vi.fn(), refresh: second }),
      },
      logger,
    );

    const results = await p.refreshAll();

    expect(second).toHaveBeenCalledTimes(1);
    expect(results).toEqual([
      { module: "a", ok: false, error: "boom" },
      { module: "b", ok: true },
    ]);
    expect(logger.logs.some((l) => l.level === "error" && l.msg.includes("boom"))).toBe(true);
    expect(logger.logs.some((l) => l.level === "info" && l.msg.includes("b"))).toBe(true);
  });

  it("snapshotStatuses lists the modules that report one, in config order; others are skipped", async () => {
    const p = provider(
      {
        a: () => ({ name: "a", authorize: vi.fn(), snapshotStatus: vi.fn().mockResolvedValue({ state: "missing" }) }),
        b: () => ({ name: "b", authorize: vi.fn() }),
        c: () => ({ name: "c", authorize: vi.fn(), snapshotStatus: vi.fn().mockResolvedValue({ state: "present", ageMs: 5 }) }),
      },
      new MockLogger(),
    );
    expect(await p.snapshotStatuses()).toEqual([
      { module: "a", status: { state: "missing" } },
      { module: "c", status: { state: "present", ageMs: 5 } },
    ]);
  });

  it("skips modules without refresh", async () => {
    const p = provider({ a: () => ({ name: "a", authorize: vi.fn() }) }, new MockLogger());
    expect(await p.refreshAll()).toEqual([]);
  });

  it("cachePaths lists the modules that have a cache file (item 10)", () => {
    const p = provider(
      {
        a: () => ({ name: "a", authorize: vi.fn(), cachePath: "/ct-radius/cache/a.sqlite" }),
        b: () => ({ name: "b", authorize: vi.fn() }),
      },
      new MockLogger(),
    );
    expect(p.cachePaths()).toEqual([{ module: "a", path: "/ct-radius/cache/a.sqlite" }]);
  });
});

describe("CtAuthProvider.checkCredentials", () => {
  beforeEach(() => {
    Object.keys(moduleRegistry).forEach((k) => delete moduleRegistry[k]);
  });

  it("checks every module that can, and reports all failures in one error", async () => {
    const ok = vi.fn().mockResolvedValue(undefined);
    const p = provider(
      {
        a: () => ({ name: "a", authorize: vi.fn(), checkCredentials: vi.fn().mockRejectedValue(new Error("a: key missing")) }),
        b: () => ({ name: "b", authorize: vi.fn() }),
        c: () => ({ name: "c", authorize: vi.fn(), checkCredentials: ok }),
      },
      new MockLogger(),
    );
    await expect(p.checkCredentials()).rejects.toThrow("a: key missing");
    expect(ok).toHaveBeenCalledTimes(1);
  });

  it("resolves when no module has credentials to check", async () => {
    const p = provider({ b: () => ({ name: "b", authorize: vi.fn() }) }, new MockLogger());
    await expect(p.checkCredentials()).resolves.toBeUndefined();
  });
});
