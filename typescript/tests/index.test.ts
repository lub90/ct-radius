import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import * as index from "../src/index.js"; // IMPORTANT: namespace import
import fs from "fs";
import os from "os";
import { spawnSync } from "child_process";
import path from "path";
import { authenticateUser } from "../src/authenticateUser.js";
import { runRefresh } from "../src/refresh.js";


vi.mock("../src/authenticateUser.js", () => ({
  authenticateUser: vi.fn(),
}));

vi.mock("../src/refresh.js", () => ({
  runRefresh: vi.fn(),
}));

vi.mock("../src/core/cache/RefreshLock.js", () => ({
  installLockReleaseOnSignals: vi.fn(),
}));
import { installLockReleaseOnSignals } from "../src/core/cache/RefreshLock.js";

describe("main", () => {
  let originalArgv: string[];

  beforeEach(() => {
    originalArgv = process.argv;

    // process.exit mock to prevent real ending, we are then catching the error and checking for correct return type
    vi.spyOn(process, "exit").mockImplementation((code: number) => { throw new Error(`EXIT_${code}`); });
    vi.spyOn(console, "error").mockImplementation(() => { });
    vi.spyOn(console, "log").mockImplementation(() => { });
  });

  afterEach(() => {
    process.argv = originalArgv;
    vi.clearAllMocks();
    vi.restoreAllMocks();
  });

  it("should reject when required --config is missing", async () => {
    process.argv = ["node", "script.js", "--username", "testuser"];
    (authenticateUser as any).mockResolvedValue(0);

    await expect(index.main()).rejects.toThrow("EXIT_1");

    expect(console.log).toHaveBeenCalledWith("Auth-Type := Reject");
    expect(console.error).toHaveBeenCalledTimes(1);
    expect(authenticateUser).not.toHaveBeenCalled();
    expect(process.exit).toHaveBeenCalledWith(1);
  });

  it("should reject when required --username is missing", async () => {
    process.argv = ["node", "script.js", "--config", "config.json"];
    (authenticateUser as any).mockResolvedValue(0);

    await expect(index.main()).rejects.toThrow("EXIT_1");

    expect(console.log).toHaveBeenCalledWith("Auth-Type := Reject");
    expect(console.error).toHaveBeenCalledTimes(1);
    expect(authenticateUser).not.toHaveBeenCalled();
    expect(process.exit).toHaveBeenCalledWith(1);
  });

  it("should call authenticateUser with correct parameters and exit correctly", async () => {
    (authenticateUser as any).mockResolvedValue(0);

    process.argv = [
      "node",
      "script.js",
      "--config",
      "config.json",
      "--username",
      "testuser",
      "--env",
      "env.file",
      "--log",
      "mylog.log",
    ];

    await expect(index.main()).rejects.toThrow("EXIT_0");

    expect(authenticateUser).toHaveBeenCalledWith(
      "config.json",
      "env.file",
      "testuser",
      expect.any(Object) // logger
    );
    expect(authenticateUser).toHaveBeenCalledTimes(1);
    expect(process.exit).toHaveBeenCalledWith(0);
  });

  it("should exit with code returned by authenticateUser", async () => {
    (authenticateUser as any).mockResolvedValue(1);

    process.argv = [
      "node",
      "script.js",
      "--config",
      "config.json",
      "--username",
      "testuser",
    ];

    await expect(index.main()).rejects.toThrow("EXIT_1");

    expect(authenticateUser).toHaveBeenCalledTimes(1);
    expect(process.exit).toHaveBeenCalledWith(1);
  });
  it("refresh dispatches without --username", async () => {
    (runRefresh as any).mockResolvedValue(0);
    process.argv = ["node", "script.js", "refresh", "--config", "c.json"];

    await expect(index.main()).rejects.toThrow("EXIT_0");

    expect(runRefresh).toHaveBeenCalledWith(["--config", "c.json"]);
    expect(authenticateUser).not.toHaveBeenCalled();
  });

  it("login and refresh processes release a held refresh lock on SIGTERM/SIGINT (item 1c)", async () => {
    (authenticateUser as any).mockResolvedValue(0);
    process.argv = ["node", "script.js", "--config", "config.json", "--username", "testuser"];
    await expect(index.main()).rejects.toThrow("EXIT_0");
    expect(installLockReleaseOnSignals).toHaveBeenCalledTimes(1);

    (runRefresh as any).mockResolvedValue(0);
    process.argv = ["node", "script.js", "refresh", "--config", "c.json"];
    await expect(index.main()).rejects.toThrow("EXIT_0");
    expect(installLockReleaseOnSignals).toHaveBeenCalledTimes(2);
  });

  it("refresh exits with the code of runRefresh", async () => {
    (runRefresh as any).mockResolvedValue(1);
    process.argv = ["node", "script.js", "refresh", "--config", "c.json"];
    await expect(index.main()).rejects.toThrow("EXIT_1");
  });

  describe("keygen", () => {
    let dir: string;
    beforeEach(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), "idx-keygen-"));
      delete process.env.CT_GROUPS_MACHINE_CLIENT_KEY_PWD;
    });
    afterEach(() => {
      fs.rmSync(dir, { recursive: true, force: true });
      delete process.env.CT_GROUPS_MACHINE_CLIENT_KEY_PWD;
    });

    it("prints the public key and does not call authenticateUser", async () => {
      process.env.CT_GROUPS_MACHINE_CLIENT_KEY_PWD = "pw-for-test";
      const out = path.join(dir, "k.pem");
      process.argv = ["node", "script.js", "keygen", "--out", out];

      await expect(index.main()).rejects.toThrow("EXIT_0");

      const printed = (console.log as any).mock.calls.map((c: any[]) => c.join(" ")).join("\n");
      expect(printed).toMatch(/ct-radius/);
      expect(printed).toMatch(/entries:read/);
      expect(printed).toMatch(/[A-Za-z0-9_-]{43}/);
      expect(printed).not.toContain("pw-for-test");
      expect(fs.existsSync(out)).toBe(true);
      expect(authenticateUser).not.toHaveBeenCalled();
    });

    it("fails without passphrase and creates no file", async () => {
      const out = path.join(dir, "k.pem");
      process.argv = ["node", "script.js", "keygen", "--out", out];

      await expect(index.main()).rejects.toThrow("EXIT_1");

      expect(console.error).toHaveBeenCalledTimes(1);
      expect(fs.existsSync(out)).toBe(false);
    });

    it("rejects an invalid client id", async () => {
      process.env.CT_GROUPS_MACHINE_CLIENT_KEY_PWD = "pw-for-test";
      const out = path.join(dir, "k.pem");
      process.argv = ["node", "script.js", "keygen", "--out", out, "--client-id", "Bad ID"];

      await expect(index.main()).rejects.toThrow("EXIT_1");
      expect(fs.existsSync(out)).toBe(false);
    });
  });
});

describe("login logger", () => {
  it("writes synchronously: a line is in the file right after the call, without a worker thread", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ct-radius-login-log-"));
    try {
      const logPath = path.join(dir, "authorize.log");
      const logger = index.createLogger(logPath);
      logger.info("first line");
      logger.error("second line");
      const lines = fs.readFileSync(logPath, "utf8").trim().split("\n").map((l) => JSON.parse(l));
      expect(lines.map((l) => [l.level, l.msg])).toEqual([["INFO", "first line"], ["ERROR", "second line"]]);
      expect(typeof lines[0].time).toBe("string");
      expect(lines[0].levelNum).toBe(30);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("appends to an existing log", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ct-radius-login-log-"));
    try {
      const logPath = path.join(dir, "authorize.log");
      fs.writeFileSync(logPath, '{"msg":"old"}\n');
      index.createLogger(logPath).info("new");
      expect(fs.readFileSync(logPath, "utf8").trim().split("\n")).toHaveLength(2);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  describe("a log file that can't be opened", () => {
    let dir: string;
    beforeEach(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), "ct-radius-login-log-"));
    });
    afterEach(() => {
      fs.rmSync(dir, { recursive: true, force: true });
    });

    /** What a login process with this log path writes; FreeRADIUS reads its answer from stdout. */
    function run(logPath: string) {
      const code = `import { createLogger } from ${JSON.stringify(path.resolve("src/index.ts"))};
        const logger = createLogger(${JSON.stringify(logPath)});
        logger.info("the login goes on");
        logger.flush();
        console.log("answer");`;
      return spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", code], { encoding: "utf8" });
    }

    it("missing folder: the login goes on and its lines go to stderr, never to stdout", { timeout: 30_000 }, () => {
      const logPath = path.join(dir, "missing", "authorize.log");
      const { status, stdout, stderr } = run(logPath);
      expect(status).toBe(0);
      expect(stdout).toBe("answer\n");
      const lines = stderr.trim().split("\n").map((l) => JSON.parse(l));
      expect(lines.map((l) => l.level)).toEqual(["ERROR", "INFO"]);
      expect(lines[0].msg).toContain(logPath);
      expect(lines[0].msg).toContain("ENOENT");
      expect(lines[1].msg).toBe("the login goes on");
    });

    it.skipIf(process.getuid?.() === 0)("missing permission: the login goes on and its lines go to stderr", { timeout: 30_000 }, () => {
      const logPath = path.join(dir, "authorize.log");
      fs.writeFileSync(logPath, "", { mode: 0o444 });
      const { status, stdout, stderr } = run(logPath);
      expect(status).toBe(0);
      expect(stdout).toBe("answer\n");
      expect(stderr).toContain("EACCES");
      expect(stderr).toContain("the login goes on");
      expect(fs.readFileSync(logPath, "utf8")).toBe("");
    });
  });

  it.skipIf(process.platform !== "linux")("a failing write (disk full) never throws into the login", () => {
    const logger = index.createLogger("/dev/full");
    expect(() => {
      logger.info("a line that can't be written");
      logger.error("another one");
      logger.flush();
    }).not.toThrow();
  });
});
