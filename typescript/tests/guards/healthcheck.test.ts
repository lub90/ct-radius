// The healthcheck of ct-radius-refresh (setup/docker-compose.yml) runs the `health` command with the files the
// refresh loop uses, as the service user, every 5 minutes after a 5 minute start period. ct-radius-server has none:
// FreeRADIUS keeps serving known people, "unhealthy" there would mislead. Regexes, like refreshNow.test.ts.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const compose = fs.readFileSync(path.resolve(__dirname, "..", "..", "..", "setup", "docker-compose.yml"), "utf8");

/** The block of one service: from its name line to the next line with the same indent (or the top-level key). */
function serviceBlock(name: string): string {
  const start = compose.search(new RegExp(`^  ${name}:\\s*$`, "m"));
  if (start < 0) throw new Error(`no service ${name}`);
  const rest = compose.slice(start + 1);
  const end = rest.search(/^ {2}\S|^\S/m);
  return end < 0 ? compose.slice(start) : compose.slice(start, start + 1 + end);
}

/** `--config <path>` of the refresh loop's command (no --env: the service gets two variables, see below). */
function loopConfig(): string {
  const m = /do node (\S+) refresh --config (\S+) &/.exec(serviceBlock("ct-radius-refresh"));
  if (!m) throw new Error("no refresh command in the ct-radius-refresh entrypoint");
  return m[2]!;
}

describe("healthcheck of ct-radius-refresh", () => {
  const refresh = serviceBlock("ct-radius-refresh");

  it("runs the health command with the refresh loop's config", () => {
    const test = /^ {6}test: (\[.*\])\s*$/m.exec(refresh);
    expect(test, "healthcheck test line").not.toBeNull();
    expect(JSON.parse(test![1]!)).toEqual([
      "CMD", "node", "/ct-radius/dist/index.js", "health", "--config", loopConfig(),
    ]);
  });

  it("checks every 5 minutes, after a 5 minute start period, unhealthy at the first failure", () => {
    const hc = /^ {4}healthcheck:\n((?: {6}.*\n)+)/m.exec(refresh);
    expect(hc, "healthcheck block").not.toBeNull();
    const settings = Object.fromEntries(
      hc![1]!.split("\n").filter(Boolean).map((l) => l.trim().split(/:\s+/, 2) as [string, string])
    );
    expect(settings).toMatchObject({ interval: "5m", timeout: "30s", start_period: "5m", retries: "1" });
  });

  it("runs as the service user (healthchecks run as the container's user)", () => {
    expect(refresh).toMatch(/^ {4}user: "65998:65998"\s*$/m);
  });

  it("ct-radius-server has no healthcheck", () => {
    expect(serviceBlock("ct-radius-server")).not.toMatch(/healthcheck:/);
  });
});

// Issue #5: the refresh container holds only what it needs to load the lists from ChurchTools.
describe("ct-radius-refresh gets only the ChurchTools URL and token", () => {
  const refresh = serviceBlock("ct-radius-refresh");

  it("has no env_file and no --env (the whole .env would come with them)", () => {
    expect(refresh).not.toMatch(/env_file:/);
    expect(refresh).not.toMatch(/--env\b/);
  });

  it("mounts neither .env nor a key", () => {
    const volumes = refresh.split("\n").filter((l) => /^ {6}- ['"]?\.\//.test(l));
    for (const v of volumes) {
      expect(v).not.toMatch(/\.env|\.pem|\.key/);
    }
  });

  it("gets exactly CT_SERVER_URL and CT_API_TOKEN, interpolated from the folder's .env; compose stops if one is missing", () => {
    const env = /^ {4}environment:\n((?: {6}.*\n)+)/m.exec(refresh);
    expect(env, "environment block").not.toBeNull();
    const entries = env![1]!.split("\n").filter(Boolean).map((l) => l.trim());
    expect(entries).toEqual([
      "CT_SERVER_URL: ${CT_SERVER_URL:?set CT_SERVER_URL in .env}",
      "CT_API_TOKEN: ${CT_API_TOKEN:?set CT_API_TOKEN in .env}",
    ]);
  });
});
