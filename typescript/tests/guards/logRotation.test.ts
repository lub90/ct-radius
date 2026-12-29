// The shipped log rotation (#90): generate-necessary-files.sh writes logrotate.conf for the operator's folder, and
// set-permissions.sh installs it on the host after a question. Runs the real scripts with a fake `sudo` on PATH; the
// rotation itself runs with the real logrotate in docker/compose-login-test.sh.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const setupDir = path.resolve(__dirname, "..", "..", "..", "setup");

let dir: string;
beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ct-rotation-")));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function run(script: string, input: string, env: Record<string, string> = {}, cwd = dir) {
  return spawnSync("bash", [path.join(setupDir, script)], {
    input,
    cwd,
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: dir, ...env }
  });
}

/** The lines of a logrotate file without comments and empty lines, trimmed. */
function directives(file: string): string[] {
  return fs
    .readFileSync(file, "utf8")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "" && !l.startsWith("#"));
}

describe("generate-necessary-files.sh: logrotate.conf", () => {
  /** Runs the script inside the new folder `name` with the answer ".", or with `answer` from the folder above. */
  function generate(name: string, answer?: string) {
    const folder = path.join(dir, name);
    fs.mkdirSync(folder, { recursive: true });
    const r = run("generate-necessary-files.sh", `${answer ?? "."}\n`, {}, answer === undefined ? folder : dir);
    expect(r.status, r.stderr).toBe(0);
    return { folder, conf: path.join(folder, "logrotate.conf"), out: r.stdout };
  }

  it("names both logs of the folder and keeps them for 30 days", () => {
    const { folder, conf } = generate("ct-radius");
    expect(directives(conf)).toEqual([
      `"${folder}/radius.log" "${folder}/authorize.log" {`,
      "su root root",
      "daily",
      "maxsize 50M",
      "rotate 30",
      "ifempty",
      "nodateext",
      "missingok",
      "copytruncate",
      "compress",
      "delaycompress",
      "}"
    ]);
    expect(fs.readFileSync(conf, "utf8")).not.toContain("/path/to/your/folder");
  });

  it.each(["with space", "a&b"])("keeps the folder name '%s' as it is", (name) => {
    const { folder, conf } = generate(name);
    expect(directives(conf)[0]).toBe(`"${folder}/radius.log" "${folder}/authorize.log" {`);
  });

  it.each(["absolute", "relative"])("writes the absolute path for an %s answer", (kind) => {
    const { folder, conf } = generate("ct-radius", kind === "absolute" ? path.join(dir, "ct-radius") : "ct-radius");
    expect(directives(conf)[0]).toBe(`"${folder}/radius.log" "${folder}/authorize.log" {`);
  });

  it("doesn't overwrite the operator's logrotate.conf", () => {
    fs.mkdirSync(path.join(dir, "ct-radius"));
    fs.writeFileSync(path.join(dir, "ct-radius", "logrotate.conf"), "mine\n");
    const { conf, out } = generate("ct-radius");
    expect(fs.readFileSync(conf, "utf8")).toBe("mine\n");
    expect(out).toContain("Already exists: ./logrotate.conf");
  });

  it.each(["a[1]", "a{b", "a}b", "a*b", "a?b", "a\nb", "a'b", 'a"b', "a\\b"])("warns and writes no file for the folder name '%s'", (name) => {
    const { folder, conf, out } = generate(name);
    expect(fs.existsSync(conf)).toBe(false);
    expect(out).toMatch(/⚠️.*logrotate\.conf not created/);
    expect(fs.existsSync(path.join(folder, "docker-compose.yml"))).toBe(true); // the rest is still created
  });
});

describe("generate-necessary-files.sh: a folder it can't write to", () => {
  it("doesn't report logrotate.conf as created", () => {
    // a dangling link into a missing folder: writing fails for every user, also for root
    fs.symlinkSync(path.join(dir, "missing", "file"), path.join(dir, "logrotate.conf"));
    const r = run("generate-necessary-files.sh", ".\n");
    expect(r.status, r.stderr).toBe(0);
    expect(fs.existsSync(path.join(dir, "radius.log"))).toBe(true);
    expect(r.stdout).not.toMatch(/✅.*logrotate\.conf/);
    expect(r.stdout).toContain("⚠️ ./logrotate.conf could not be written");
  });
});

describe("set-permissions.sh: installing logrotate.conf", () => {
  const CONF = "# rotation of the test\n\"/x/radius.log\" {\n  daily\n}\n";
  let folder: string;
  let etc: string;
  let target: string;

  beforeEach(() => {
    folder = path.join(dir, "folder");
    etc = path.join(dir, "logrotate.d");
    target = path.join(etc, "ct-radius");
    fs.mkdirSync(folder);
    fs.mkdirSync(etc);
    fs.writeFileSync(path.join(folder, "logrotate.conf"), CONF);
    // Records each call. chown and install's owner need root: the first is skipped, the second dropped.
    const bin = path.join(dir, "bin");
    fs.mkdirSync(bin);
    fs.writeFileSync(
      path.join(bin, "sudo"),
      `#!/bin/bash
printf '%s\\n' "$*" >> "${dir}/sudo.log"
case "$1" in
  chown) exit 0 ;;
  install) [ -e "${dir}/install-fails" ] && exit 1
    [ -e "${dir}/swap" ] && echo swapped > "${dir}/folder/logrotate.conf"
    args=(); while [ $# -gt 0 ]; do case "$1" in -o | -g) shift 2 ;; *) args+=("$1"); shift ;; esac; done
    exec "\${args[@]}" ;;
  *) exec "$@" ;;
esac
`,
      { mode: 0o755 }
    );
  });

  function setPermissions(answer: string, env: Record<string, string> = {}) {
    const r = run("set-permissions.sh", `${folder}\n${answer}`, {
      PATH: `${path.join(dir, "bin")}:${process.env.PATH ?? "/usr/bin:/bin"}`,
      LOGROTATE_DIR: etc,
      LOGROTATE: "/bin/true", // the host of the tests may have none
      ...env
    });
    expect(r.status, r.stderr).toBe(0);
    return r.stdout;
  }
  const installs = () =>
    fs.existsSync(path.join(dir, "sudo.log"))
      ? fs.readFileSync(path.join(dir, "sudo.log"), "utf8").split("\n").filter((l) => l.startsWith("install "))
      : [];

  it.each(["y", "Y", "yes"])("shows the file and installs it for root after '%s'", (answer) => {
    const out = setPermissions(`${answer}\n`);
    expect(out).toContain(CONF);
    expect(fs.readFileSync(target, "utf8")).toBe(CONF);
    expect(fs.statSync(target).mode & 0o777).toBe(0o644);
    expect(installs()).toHaveLength(1);
    expect(installs()[0]).toContain("-o root -g root -m 644");
    expect(out).toContain(`✅ Log rotation installed: ${target}`);
  });

  it("installs exactly the shown text, also when the file is changed after the question", () => {
    fs.writeFileSync(path.join(dir, "swap"), "");
    setPermissions("y\n");
    expect(fs.readFileSync(path.join(folder, "logrotate.conf"), "utf8")).toBe("swapped\n");
    expect(fs.readFileSync(target, "utf8")).toBe(CONF);
  });

  it("installs an empty line at the end too, so the next run finds the same file", () => {
    fs.writeFileSync(path.join(folder, "logrotate.conf"), `${CONF}\n`);
    setPermissions("y\n");
    expect(setPermissions("")).toContain("Log rotation is already installed");
  });

  it("uses /etc/logrotate.d by default", () => {
    const out = setPermissions("n\n", { LOGROTATE_DIR: "" });
    expect(out).toContain("/etc/logrotate.d");
    expect(installs()).toEqual([]);
  });

  it.each([
    ["n", "n\n"],
    ["an empty line", "\n"],
    ["anything else", "yikes\n"],
    ["the end of the input", ""]
  ])("installs nothing after %s, and says how to do it later", (_name, answer) => {
    const out = setPermissions(answer);
    expect(fs.readdirSync(etc)).toEqual([]);
    expect(installs()).toEqual([]);
    expect(out).toContain("⚠️ Log rotation not installed");
    expect(out).toContain(`sudo install -o root -g root -m 644 ${folder}/logrotate.conf ${target}`);
  });

  it("prints a command that can be pasted for any folder name", () => {
    const odd = path.join(dir, "a b$HOME");
    fs.renameSync(folder, odd);
    const r = run("set-permissions.sh", ".\nn\n", {
      PATH: `${path.join(dir, "bin")}:${process.env.PATH ?? "/usr/bin:/bin"}`,
      LOGROTATE: "/bin/true",
      LOGROTATE_DIR: odd // stands for the folder in the command: the script's own answer is "."
    }, odd);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain(`-m 644 ./logrotate.conf ${dir}/a\\ b\\$HOME/ct-radius`);
  });

  it("installs no file with control characters, which could hide lines from the operator", () => {
    fs.writeFileSync(path.join(folder, "logrotate.conf"), `${CONF}\x1b[8mprerotate\x1b[0m\n`);
    const out = setPermissions("y\n");
    expect(installs()).toEqual([]);
    expect(out).toMatch(/⚠️.*control characters/);
    expect(out).not.toContain("\x1b");
  });

  it("asks nothing when the same file is installed already", () => {
    fs.writeFileSync(target, CONF);
    const out = setPermissions("y\n");
    expect(installs()).toEqual([]);
    expect(out).toContain(`Log rotation is already installed: ${target}`);
    expect(out).not.toContain(CONF);
  });

  it("never overwrites another file of that name", () => {
    fs.writeFileSync(target, "mine\n");
    const out = setPermissions("y\n");
    expect(fs.readFileSync(target, "utf8")).toBe("mine\n");
    expect(installs()).toEqual([]);
    expect(out).toMatch(/⚠️.*differs/);
  });

  it("never installs over a link, also one that leads nowhere", () => {
    fs.symlinkSync(path.join(dir, "missing"), target);
    expect(setPermissions("y\n")).toMatch(/⚠️.*differs/);
    expect(installs()).toEqual([]);
  });

  it.skipIf(process.getuid?.() === 0)("says so when logrotate.conf can't be read", () => {
    fs.chmodSync(path.join(folder, "logrotate.conf"), 0o000);
    expect(setPermissions("y\n")).toMatch(/⚠️ Log rotation not installed: .* can't be read/);
    expect(installs()).toEqual([]);
  });

  it("names the missing logrotate.conf of an older folder", () => {
    fs.rmSync(path.join(folder, "logrotate.conf"));
    const out = setPermissions("y\n");
    expect(installs()).toEqual([]);
    expect(out).toContain(`⚠️ File not found: ${folder}/logrotate.conf`);
    expect(out).toContain("generate-necessary-files.sh");
  });

  /** A PATH with the fakes and what the script needs, but no logrotate. */
  function pathWithoutLogrotate(): string {
    const bin = path.join(dir, "bin");
    for (const tool of ["bash", "getent", "cut", "cat", "cmp", "chmod"]) {
      const real = spawnSync("sh", ["-c", `command -v ${tool}`], { encoding: "utf8" }).stdout.trim();
      fs.symlinkSync(real, path.join(bin, tool));
    }
    return bin;
  }

  it("finds logrotate at its usual path although it isn't in PATH", () => {
    expect(setPermissions("n\n", { PATH: pathWithoutLogrotate(), LOGROTATE: "/bin/true" })).toContain(CONF);
    expect(fs.readFileSync(path.join(setupDir, "set-permissions.sh"), "utf8")).toContain(
      'LOGROTATE="${LOGROTATE:-/usr/sbin/logrotate}"'
    );
  });

  it("finds logrotate in PATH when it isn't at its usual path", () => {
    const bin = pathWithoutLogrotate();
    fs.symlinkSync("/bin/true", path.join(bin, "logrotate"));
    expect(setPermissions("n\n", { PATH: bin, LOGROTATE: path.join(dir, "none") })).toContain(CONF);
  });

  it.each(["the program", "its folder"])("installs nothing when the host lacks %s of logrotate", (missing) => {
    if (missing === "its folder") fs.rmdirSync(etc);
    const out = setPermissions("y\n", missing === "the program" ? { PATH: pathWithoutLogrotate(), LOGROTATE: path.join(dir, "none") } : {});
    expect(installs()).toEqual([]);
    expect(out).toContain("⚠️ This host has no logrotate");
  });

  it("reports a failed installation instead of a success", () => {
    fs.writeFileSync(path.join(dir, "install-fails"), "");
    const log = path.join(folder, "radius.log");
    fs.writeFileSync(log, "", { mode: 0o600 });
    const out = setPermissions("y\n");
    expect(fs.statSync(log).mode & 0o777).toBe(0o660); // the permissions set before stay
    expect(out).toContain("Permissions successfully updated");
    expect(installs()).toHaveLength(1);
    expect(out).not.toContain("✅ Log rotation installed");
    expect(out).toContain("⚠️ Log rotation not installed");
  });
});
