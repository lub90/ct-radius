// setup/refresh-now.sh: the operator's way to load the lists at once instead of waiting for the next run of
// ct-radius-refresh (logins never refresh for an unknown name). Runs against a fake `docker` on PATH.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const repoDir = path.resolve(__dirname, "..", "..", "..");
const script = path.join(repoDir, "setup", "refresh-now.sh");
const compose = fs.readFileSync(path.join(repoDir, "setup", "docker-compose.yml"), "utf8");

/** The refresh command of the compose service's loop: `node … refresh --config … --env …`. */
function loopRefreshCommand(): string {
  const m = /do (node \S+ refresh [^&]+?) &/.exec(compose);
  if (!m) throw new Error("no refresh command in the ct-radius-refresh entrypoint");
  return m[1]!.trim();
}

describe("setup/refresh-now.sh", () => {
  let dir: string;
  let bin: string;
  let folder: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "ct-refresh-now-"));
    bin = path.join(dir, "bin");
    folder = path.join(dir, "container folder"); // a space, as an operator's path may have
    fs.mkdirSync(bin);
    fs.mkdirSync(folder);
    fs.copyFileSync(script, path.join(folder, "refresh-now.sh"));
    fs.chmodSync(path.join(folder, "refresh-now.sh"), 0o755);
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  /** A fake docker that records its arguments and working directory and exits with `code`. */
  function fakeDocker(code: number) {
    fs.writeFileSync(
      path.join(bin, "docker"),
      `#!/bin/sh\nprintf '%s\\n' "$PWD" > "${dir}/cwd"\nprintf '%s\\n' "$@" > "${dir}/args"\nexit ${code}\n`,
      { mode: 0o755 }
    );
  }
  const run = () =>
    spawnSync(path.join(folder, "refresh-now.sh"), [], {
      cwd: dir, // not the container folder: the script must find its compose file itself
      encoding: "utf8",
      env: { PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}` }
    });

  it("runs the refresh service's own refresh command in it, from the script's folder", () => {
    fakeDocker(0);
    const r = run();
    expect(r.status, r.stderr).toBe(0);
    expect(fs.readFileSync(path.join(dir, "cwd"), "utf8").trim()).toBe(folder);
    const args = fs.readFileSync(path.join(dir, "args"), "utf8").trim().split("\n");
    expect(args.slice(0, 4)).toEqual(["compose", "exec", "-T", "ct-radius-refresh"]);
    expect(args.slice(4).join(" ")).toBe(loopRefreshCommand());
  });

  it("passes the refresh's exit code on (a failed refresh fails the script)", () => {
    fakeDocker(3);
    expect(run().status).toBe(3);
  });

  it("is executable in the repository", () => {
    expect(fs.statSync(script).mode & 0o111).not.toBe(0);
  });
});

describe("generate-necessary-files.sh and refresh-now.sh", () => {
  it("copies refresh-now.sh into the container folder, executable", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ct-generate-"));
    try {
      const r = spawnSync("bash", [path.join(repoDir, "setup", "generate-necessary-files.sh")], {
        input: `${dir}\n`,
        encoding: "utf8",
        env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: dir }
      });
      expect(r.status, r.stderr).toBe(0);
      const copied = path.join(dir, "refresh-now.sh");
      expect(fs.readFileSync(copied, "utf8")).toBe(fs.readFileSync(script, "utf8"));
      expect(fs.statSync(copied).mode & 0o111).not.toBe(0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
