import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { runRefresh } from "../src/refresh.js";
import { CtAuthProvider } from "../src/core/CtAuthProvider.js";

vi.mock("../src/core/CtAuthProvider.js");

describe("runRefresh", () => {
  const refreshAll = vi.fn();

  beforeEach(() => {
    refreshAll.mockReset();
    vi.mocked(CtAuthProvider).mockClear();
    vi.mocked(CtAuthProvider).mockImplementation(function () {
      return { refreshAll } as unknown as CtAuthProvider;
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
    expect(await runRefresh(["--config", "c.json", "--env", "e.env"])).toBe(0);
    expect(CtAuthProvider).toHaveBeenCalledWith("c.json", "e.env", expect.any(Object));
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
});
