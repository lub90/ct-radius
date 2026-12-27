import fs from "fs";
import os from "os";
import path from "path";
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

  describe("--log", () => {
    let dir: string;
    beforeEach(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), "ct-radius-check-log-"));
      checkCredentials.mockResolvedValue(undefined);
    });
    afterEach(() => {
      fs.rmSync(dir, { recursive: true, force: true });
    });

    it("a log file that can be written: only the OK line, the file stays as it is", async () => {
      const log = path.join(dir, "authorize.log");
      fs.writeFileSync(log, "old\n");
      expect(await runCheck(["--config", "c.json", "--log", log])).toBe(0);
      expect(err).toEqual([]);
      expect(fs.readFileSync(log, "utf8")).toBe("old\n");
    });

    it("reports a log file that can't be written and still checks the keys", async () => {
      const log = path.join(dir, "missing", "authorize.log");
      expect(await runCheck(["--config", "c.json", "--log", log])).toBe(1);
      expect(err).toHaveLength(1);
      expect(err[0]).toMatch(/^ct-radius check failed: the log file .*missing\/authorize\.log can't be written \(ENOENT/);
      expect(err[0]).toContain("logins still work");
      expect(out.join("")).toContain("ct-radius check: OK");
    });

    it("reports both: the log file and a key that doesn't load", async () => {
      checkCredentials.mockRejectedValue(new Error("no key"));
      expect(await runCheck(["--config", "c.json", "--log", path.join(dir, "missing", "a.log")])).toBe(1);
      expect(err).toHaveLength(2);
      expect(err[1]).toContain("no key");
    });
  });

  it("returns 1 without --config", async () => {
    expect(await runCheck([])).toBe(1);
    expect(CtAuthProvider).not.toHaveBeenCalled();
  });
});
