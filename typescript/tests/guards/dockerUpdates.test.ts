// Guards: every image build brings the current Ubuntu and FreeRADIUS updates. A build without them still succeeds, so
// neither CI nor the login tests would notice.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const repo = path.resolve(__dirname, "..", "..", "..");
/** The Dockerfile without comments, one line per instruction, by stage name. */
function stages(): Map<string, string[]> {
  const text = fs.readFileSync(path.join(repo, "docker", "Dockerfile"), "utf8").replace(/^\s*#.*\n/gm, "").replace(/\\\n\s*/g, "");
  const out = new Map<string, string[]>();
  let current: string[] = [];
  for (const line of text.split("\n").map((l) => l.trim()).filter(Boolean)) {
    if (line.startsWith("FROM ")) out.set(line.split(/ AS /i)[1] ?? "(last)", (current = []));
    current.push(line);
  }
  return out;
}

describe("Dockerfile", () => {
  it("the base stage installs all updates, in a layer that changes with PACKAGES_DATE", () => {
    const base = stages().get("base")!;
    expect(base[0]).toMatch(/^FROM ubuntu:24\.04 /);
    const arg = base.findIndex((l) => /^ARG PACKAGES_DATE\b/.test(l));
    const run = base.findIndex((l) => l.startsWith("RUN "));
    expect(arg).toBeGreaterThan(0);
    expect(run).toBeGreaterThan(arg);
    expect(base[run]).toMatch(/\$PACKAGES_DATE\b.*apt-get update .*&& apt-get upgrade -y/);
  });

  it("FreeRADIUS is installed in a stage built on it", () => {
    const withRadius = [...stages().values()].filter((s) => s.some((l) => /apt-get install .*\bfreeradius\b/.test(l)));
    expect(withRadius).toHaveLength(1);
    expect(withRadius[0][0]).toMatch(/^FROM base\b/);
  });

  it("a package list that can't be loaded stops the build", () => {
    const updates = [...stages().values()].flat().flatMap((l) => l.match(/apt-get update[^&]*/g) ?? []);
    expect(updates.length).toBeGreaterThanOrEqual(3);
    for (const u of updates) expect(u).toContain("--error-on=any");
  });
});

describe("setup/build-docker.sh", () => {
  let bin: string;
  beforeEach(() => { bin = fs.mkdtempSync(path.join(os.tmpdir(), "ct-radius-docker-")); });
  afterEach(() => fs.rmSync(bin, { recursive: true, force: true }));

  it("pulls the base image, passes today's date and its own arguments on", () => {
    fs.writeFileSync(path.join(bin, "docker"), "#!/bin/sh\nfor a in \"$@\"; do echo \"$a\"; done > \"$DOCKER_ARGS\"\n", { mode: 0o755 });
    const file = path.join(bin, "args");
    const day = () => new Date().toISOString().slice(0, 10);
    const before = day();
    const run = spawnSync("bash", [path.join(repo, "setup", "build-docker.sh"), "--platform", "linux/arm64"], {
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, DOCKER_ARGS: file }, encoding: "utf8"
    });
    expect(run.status, run.stderr).toBe(0);
    const args = fs.readFileSync(file, "utf8").trim().split("\n");
    expect(args[0]).toBe("build");
    expect(args).toContain("--pull");
    expect([`PACKAGES_DATE=${before}`, `PACKAGES_DATE=${day()}`]).toContain(args[args.indexOf("--build-arg") + 1]);
    expect(args.slice(-3)).toEqual(["--platform", "linux/arm64", "."]);
  });
});
