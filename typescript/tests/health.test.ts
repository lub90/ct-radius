// The `health` command, the healthcheck of the ct-radius-refresh service (setup/docker-compose.yml): one line per
// module about its stored snapshot, exit 0 only if every snapshot is there, made for this config and young enough.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import pino from "pino";
import { DEFAULT_MAX_AGE_MINUTES, runHealth } from "../src/health.js";
import { CtAuthProvider } from "../src/core/CtAuthProvider.js";
import { SnapshotCache } from "../src/core/cache/SnapshotCache.js";
import { CONFIGURED_GROUPS_META, USERNAME_FIELD_META } from "../src/core/modules/ct-groups/loadGroupsSnapshot.js";

const MIN = 60_000;

// The first describe replaces the provider (fake.impl); the second uses the real one (fake.impl undefined).
const fake = vi.hoisted(() => ({ impl: undefined as undefined | ((...a: unknown[]) => unknown) }));
vi.mock("../src/core/CtAuthProvider.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/core/CtAuthProvider.js")>();
  return {
    ...real,
    CtAuthProvider: vi.fn(function (...args: unknown[]) {
      return fake.impl ? fake.impl(...args) : new (real.CtAuthProvider as any)(...args);
    }),
  };
});

// In the container (/ct-radius/cache exists) a cache file elsewhere is an error; the host has no such directory.
const container = vi.hoisted(() => ({ inside: false }));
vi.mock("../src/cachePaths.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/cachePaths.js")>();
  return {
    ...real,
    checkCachePaths: (paths: { module: string; path: string }[], logger: pino.Logger) =>
      real.checkCachePaths(paths, logger, container.inside),
  };
});

/** Captures stdout and stderr writes of one runHealth call. */
function capture() {
  const out: string[] = [];
  const err: string[] = [];
  vi.spyOn(process.stdout, "write").mockImplementation((s: any) => (out.push(String(s)), true));
  vi.spyOn(process.stderr, "write").mockImplementation((s: any) => (err.push(String(s)), true));
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void err.push(a.join(" ") + "\n"));
  return { out: () => out.join(""), err: () => err.join("") };
}

describe("runHealth (provider mocked)", () => {
  const snapshotStatuses = vi.fn();
  const refreshAll = vi.fn();
  const cachePaths = vi.fn();

  beforeEach(() => {
    fake.impl = () => ({ snapshotStatuses, refreshAll, cachePaths });
    cachePaths.mockReset().mockReturnValue([{ module: "ct-groups", path: "/ct-radius/cache/ct-groups.sqlite" }]);
    container.inside = false;
    vi.mocked(CtAuthProvider).mockClear();
    snapshotStatuses.mockReset();
    refreshAll.mockReset();
  });
  afterEach(() => {
    fake.impl = undefined;
    vi.restoreAllMocks();
  });

  it("in the container, a cache file outside /ct-radius/cache/ makes it unhealthy without reading snapshots", async () => {
    container.inside = true;
    cachePaths.mockReturnValue([{ module: "ct-groups", path: "/ct-radius/ct-groups.sqlite" }]);
    const io = capture();
    expect(await runHealth(["--config", "c.json"])).toBe(1);
    expect(io.err()).toMatch(/health check failed: Cache file of ct-groups \(\/ct-radius\/ct-groups.sqlite\) is not under \/ct-radius\/cache\//);
    expect(snapshotStatuses).not.toHaveBeenCalled();
  });

  it("outside the container the same path only warns", async () => {
    cachePaths.mockReturnValue([{ module: "ct-groups", path: "/ct-radius/ct-groups.sqlite" }]);
    snapshotStatuses.mockResolvedValue([{ module: "ct-groups", status: { state: "present", ageMs: MIN } }]);
    capture();
    expect(await runHealth(["--config", "c.json"])).toBe(0);
  });

  it("the default limit is 45 minutes", () => {
    expect(DEFAULT_MAX_AGE_MINUTES).toBe(45);
  });

  it("0 when every snapshot is younger than 45 minutes; never refreshes", async () => {
    snapshotStatuses.mockResolvedValue([
      { module: "ct-groups", status: { state: "present", ageMs: 12 * MIN + 59_000 } },
      { module: "ct-guests", status: { state: "present", ageMs: 44 * MIN } },
    ]);
    const io = capture();
    expect(await runHealth(["--config", "c.json", "--env", "e.env"])).toBe(0);
    expect(io.out()).toBe("ct-groups: ok, snapshot 12 minutes old\nct-guests: ok, snapshot 44 minutes old\n");
    expect(CtAuthProvider).toHaveBeenCalledWith("c.json", "e.env", expect.any(Object));
    expect(refreshAll).not.toHaveBeenCalled();
  });

  it("1 when one snapshot is older than the limit", async () => {
    snapshotStatuses.mockResolvedValue([
      { module: "ct-groups", status: { state: "present", ageMs: 46 * MIN } },
      { module: "ct-guests", status: { state: "present", ageMs: 1 * MIN } },
    ]);
    const io = capture();
    expect(await runHealth(["--config", "c.json"])).toBe(1);
    expect(io.out()).toContain("ct-groups: snapshot 46 minutes old, limit 45 minutes\n");
    expect(io.out()).toContain("ct-guests: ok, snapshot 1 minutes old\n");
  });

  it("1 when a snapshot is dated in the future", async () => {
    snapshotStatuses.mockResolvedValue([{ module: "ct-groups", status: { state: "future" } }]);
    const io = capture();
    expect(await runHealth(["--config", "c.json"])).toBe(1);
    expect(io.out()).toBe("ct-groups: snapshot dated in the future (wrong clock?)\n");
  });

  it("compares milliseconds: 45 minutes and 1 second is too old", async () => {
    snapshotStatuses.mockResolvedValue([{ module: "ct-groups", status: { state: "present", ageMs: 45 * MIN + 1000 } }]);
    capture();
    expect(await runHealth(["--config", "c.json"])).toBe(1);
  });

  it("--max-age-minutes takes fractions", async () => {
    snapshotStatuses.mockResolvedValue([{ module: "ct-groups", status: { state: "present", ageMs: 40_000 } }]);
    capture();
    expect(await runHealth(["--config", "c.json", "--max-age-minutes", "0.5"])).toBe(1);
    snapshotStatuses.mockResolvedValue([{ module: "ct-groups", status: { state: "present", ageMs: 20_000 } }]);
    expect(await runHealth(["--config", "c.json", "--max-age-minutes", "0.5"])).toBe(0);
  });

  it("1 for a missing snapshot and for one made for another config", async () => {
    snapshotStatuses.mockResolvedValue([
      { module: "ct-groups", status: { state: "otherConfig", ageMs: 1 * MIN } },
      { module: "ct-guests", status: { state: "missing" } },
    ]);
    const io = capture();
    expect(await runHealth(["--config", "c.json"])).toBe(1);
    expect(io.out()).toBe(
      "ct-groups: snapshot made for another config (e.g. changed groups)\nct-guests: no snapshot yet\n"
    );
  });

  it("1 when no module has a snapshot to check", async () => {
    snapshotStatuses.mockResolvedValue([]);
    const io = capture();
    expect(await runHealth(["--config", "c.json"])).toBe(1);
    expect(io.err()).toMatch(/no module with a snapshot/i);
  });

  it("1 when the provider can't be built, message on stderr, nothing on stdout", async () => {
    fake.impl = () => {
      throw new Error("bad config");
    };
    const io = capture();
    expect(await runHealth(["--config", "c.json"])).toBe(1);
    expect(io.out()).toBe("");
    expect(io.err()).toContain("bad config");
  });

  it.each(["0", "-1", "abc", ""])("2 for --max-age-minutes %j", async (value) => {
    capture();
    expect(await runHealth(["--config", "c.json", "--max-age-minutes", value])).toBe(2);
    expect(CtAuthProvider).not.toHaveBeenCalled();
  });

  it("non-zero without --config", async () => {
    capture();
    expect(await runHealth([])).not.toBe(0);
    expect(CtAuthProvider).not.toHaveBeenCalled();
  });
});

describe("runHealth (real provider and snapshot files)", () => {
  let dir: string;
  const savedEnv = { ...process.env };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ct-health-"));
    writeFileSync(
      join(dir, ".env"),
      ['CT_SERVER_URL="https://127.0.0.1:9"', 'CT_API_TOKEN="t"', 'CT_GROUPS_PRIVATE_DECRYPTION_KEY_PWD="p"', 'CT_GROUPS_MACHINE_CLIENT_KEY_PWD="m"', ""].join("\n")
    );
  });
  afterEach(() => {
    process.env = { ...savedEnv };
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  const groupsConfig = () => ({
    wifiAccessGroups: [10],
    pathToCacheFile: join(dir, "groups.sqlite"),
    credentials: {
      usernameFieldName: "cmsUserId",
      pathToPrivateDecryptionKey: join(dir, "decryption.pem"),
      backendUrl: "https://127.0.0.1:9",
      machineClientId: "ct-radius",
      pathToMachineClientKey: join(dir, "machine-client.pem"),
    },
  });
  function writeConfig(modules: string[]): string {
    const config: Record<string, unknown> = { allowRequestedVlan: false, vlanSeparator: "#", modules, "ct-groups": groupsConfig() };
    if (modules.includes("ct-guests")) config["ct-guests"] = { cachePath: join(dir, "guests.sqlite"), vlansRequired: false };
    const path = join(dir, "config.json");
    writeFileSync(path, JSON.stringify(config));
    return path;
  }
  async function storeSnapshot(cachePath: string, meta: Record<string, unknown> = {}) {
    const cache = new SnapshotCache<number>({
      cachePath,
      load: async () => ({ entries: { a: 1 }, meta }),
      maxAgeMs: 3_600_000,
      logger: pino({ level: "silent" }),
    });
    await cache.refresh();
    await cache.close();
  }

  it("0 with fresh snapshots of both modules, and no network call", async () => {
    await storeSnapshot(join(dir, "groups.sqlite"), { [CONFIGURED_GROUPS_META]: [10], [USERNAME_FIELD_META]: "cmsUserId" });
    await storeSnapshot(join(dir, "guests.sqlite"));
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const io = capture();
    expect(await runHealth(["--config", writeConfig(["ct-groups", "ct-guests"]), "--env", join(dir, ".env")])).toBe(0);
    expect(io.out()).toBe("ct-groups: ok, snapshot 0 minutes old\nct-guests: ok, snapshot 0 minutes old\n");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("only ct-groups configured: one line", async () => {
    await storeSnapshot(join(dir, "groups.sqlite"), { [CONFIGURED_GROUPS_META]: [10], [USERNAME_FIELD_META]: "cmsUserId" });
    const io = capture();
    expect(await runHealth(["--config", writeConfig(["ct-groups"]), "--env", join(dir, ".env")])).toBe(0);
    expect(io.out()).toBe("ct-groups: ok, snapshot 0 minutes old\n");
  });

  it("1 when the groups snapshot was made for other groups", async () => {
    await storeSnapshot(join(dir, "groups.sqlite"), { [CONFIGURED_GROUPS_META]: [11], [USERNAME_FIELD_META]: "cmsUserId" });
    const io = capture();
    expect(await runHealth(["--config", writeConfig(["ct-groups"]), "--env", join(dir, ".env")])).toBe(1);
    expect(io.out()).toBe("ct-groups: snapshot made for another config (e.g. changed groups)\n");
  });

  it("1 without any snapshot", async () => {
    const io = capture();
    expect(await runHealth(["--config", writeConfig(["ct-groups", "ct-guests"]), "--env", join(dir, ".env")])).toBe(1);
    expect(io.out()).toBe("ct-groups: no snapshot yet\nct-guests: no snapshot yet\n");
  });
});
