import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { authenticateUser } from "../src/authenticateUser.js";
import { SnapshotCache } from "../src/core/cache/SnapshotCache.js";
import { CONFIGURED_GROUPS_META, USERNAME_FIELD_META, configuredGroupIds } from "../src/core/modules/ct-groups/loadGroupsSnapshot.js";

/** The real modules with the shipped example config, ChurchTools unreachable (nothing listens on port 1). */
describe("a login with an old member list while ChurchTools is down", () => {
  let dir: string;
  let env: NodeJS.ProcessEnv;
  let stdout: string[];

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "ct-old-lists-"));
    env = { ...process.env };
    Object.assign(process.env, {
      CT_SERVER_URL: "https://127.0.0.1:1",
      CT_API_TOKEN: "invented",
      CT_GROUPS_PRIVATE_DECRYPTION_KEY_PWD: "invented",
      CT_GROUPS_MACHINE_CLIENT_KEY_PWD: "invented"
    });
    stdout = [];
    vi.spyOn(console, "log").mockImplementation((line: string) => void stdout.push(line));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.env = env;
    rmSync(dir, { recursive: true, force: true });
  });

  async function store<T>(cachePath: string, ageHours: number, entries: Record<string, T>, meta: Record<string, unknown>): Promise<void> {
    const now = () => Date.now() - ageHours * 3_600_000;
    const cache = new SnapshotCache<T>({ cachePath, load: async () => ({ entries, meta }), maxAgeMs: 1, logger: pino({ level: "silent" }), now });
    await cache.refresh();
    await cache.close();
  }

  it.each([[23, false], [25, true]])("%i hours old: a guest is refused: %s", async (hours, refused) => {
    const config = JSON.parse(readFileSync(path.join(import.meta.dirname, "../../setup/config.json"), "utf8"));
    const groups = config["ct-groups"];
    groups.pathToCacheFile = path.join(dir, "g.sqlite");
    config["ct-guests"] = { cachePath: path.join(dir, "guests.sqlite"), vlansRequired: false };
    const file = path.join(dir, "config.json");
    writeFileSync(file, JSON.stringify(config));
    await store(groups.pathToCacheFile, hours, {}, {
      [CONFIGURED_GROUPS_META]: configuredGroupIds(groups).sort((a, b) => a - b),
      [USERNAME_FIELD_META]: groups.credentials.usernameFieldName
    });
    const guest = { username: "guest-x", password: "pw1", valid: { from: "2025-01-01T00:00:00.000Z", to: null } };
    await store(config["ct-guests"].cachePath, 0, { "guest-x": guest }, {});

    const log: { level: number; msg: string }[] = [];
    const logger = pino({ level: "warn" }, { write: (line: string) => void log.push(JSON.parse(line)) });
    const code = await authenticateUser(file, undefined as unknown as string, "guest-x", logger);

    if (refused) {
      expect({ code, stdout }).toEqual({ code: 1, stdout: ["Auth-Type := Reject"] });
      expect(log.at(-1)).toMatchObject({ level: 50, msg: expect.stringMatching(/^Internal Error: The list in .*g\.sqlite is 25 h old, more than the allowed 24 h/) });
    } else {
      expect(code).toBe(0);
      expect(stdout.join("\n")).toContain('Cleartext-Password := "pw1"');
    }
  });
});
