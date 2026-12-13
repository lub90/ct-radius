import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { runCheck } from "../src/check.js";
import { CtAuthProvider } from "../src/core/CtAuthProvider.js";

vi.mock("../src/core/CtAuthProvider.js");

describe("runCheck (start check of ct-radius-server)", () => {
  const checkCredentials = vi.fn();
  let out: string[];
  let err: string[];

  beforeEach(() => {
    checkCredentials.mockReset();
    vi.mocked(CtAuthProvider).mockClear();
    vi.mocked(CtAuthProvider).mockImplementation(function () {
      return { checkCredentials } as unknown as CtAuthProvider;
    });
    out = [];
    err = [];
    vi.spyOn(process.stdout, "write").mockImplementation((s: any) => { out.push(String(s)); return true; });
    vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => { err.push(a.join(" ")); });
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("prints one OK line and returns 0 when the credentials load", async () => {
    checkCredentials.mockResolvedValue(undefined);
    expect(await runCheck(["--config", "c.json", "--env", "e.env"])).toBe(0);
    expect(CtAuthProvider).toHaveBeenCalledWith("c.json", "e.env", expect.any(Object));
    expect(out.join("")).toBe("ct-radius check: OK, the keys and passphrases for member logins load\n");
    expect(err).toEqual([]);
  });

  it("prints one error line and returns 1 when a credential is missing or wrong", async () => {
    checkCredentials.mockRejectedValue(new Error("ct-groups: CT_GROUPS_MACHINE_CLIENT_KEY_PWD must be set for member logins"));
    expect(await runCheck(["--config", "c.json", "--env", "e.env"])).toBe(1);
    expect(err).toEqual([
      "ct-radius check failed: ct-groups: CT_GROUPS_MACHINE_CLIENT_KEY_PWD must be set for member logins; member logins are rejected until this is fixed",
    ]);
    expect(out).toEqual([]);
  });

  it("returns 1 for a config that does not load", async () => {
    vi.mocked(CtAuthProvider).mockImplementation(function () {
      throw new Error("Env file not found at path: e.env");
    });
    expect(await runCheck(["--config", "c.json", "--env", "e.env"])).toBe(1);
    expect(err[0]).toMatch(/^ct-radius check failed: Env file not found at path: e.env/);
  });

  it("returns 1 without --config", async () => {
    expect(await runCheck([])).toBe(1);
    expect(CtAuthProvider).not.toHaveBeenCalled();
  });
});
