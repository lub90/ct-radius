import { Command } from "commander";
import pino from "pino";
import { checkCachePaths } from "./cachePaths.js";
import { CtAuthProvider } from "./core/CtAuthProvider.js";
import type { SnapshotStatus } from "./core/cache/SnapshotCache.js";

/**
 * A snapshot older than this means no refresh succeeded for 45 minutes: the service refreshes, then sleeps 15
 * minutes (setup/docker-compose.yml), so about three refreshes in a row failed. The healthcheck of ct-radius-refresh then reports the service as unhealthy.
 */
export const DEFAULT_MAX_AGE_MINUTES = 45;

const MINUTE_MS = 60_000;

/** One line about a module's snapshot, and whether it counts as healthy. No value from the snapshot or `.env`. */
function describe(module: string, status: SnapshotStatus, maxAgeMinutes: number): { ok: boolean; line: string } {
  switch (status.state) {
    case "missing":
      return { ok: false, line: `${module}: no snapshot yet` };
    case "otherConfig":
      return { ok: false, line: `${module}: snapshot made for another config (e.g. changed groups)` };
    case "future":
      return { ok: false, line: `${module}: snapshot dated in the future (wrong clock?)` };
    case "present": {
      const minutes = Math.floor(status.ageMs / MINUTE_MS);
      if (status.ageMs > maxAgeMinutes * MINUTE_MS) {
        return { ok: false, line: `${module}: snapshot ${minutes} minutes old, limit ${maxAgeMinutes} minutes` };
      }
      return { ok: true, line: `${module}: ok, snapshot ${minutes} minutes old` };
    }
  }
}

/**
 * Runs `health`; argv are the arguments after the word "health". Reads the stored snapshots only: no ChurchTools or
 * backend call, no refresh, no refresh lock. Returns 0 if every module's snapshot is there, made for this config and
 * not older than --max-age-minutes; 1 otherwise, on an error or a missing or unknown option; 2 for an invalid
 * --max-age-minutes.
 */
export async function runHealth(argv: string[]): Promise<number> {
  const program = new Command();
  program
    .name("health")
    .exitOverride()
    .configureOutput({ writeErr: (s) => console.error(s.trim()) })
    .requiredOption("--config <path>", "Path to your ChurchTools config file")
    .option("--env <path>", "Path to your .env file")
    .option("--max-age-minutes <n>", "Oldest snapshot that counts as healthy", String(DEFAULT_MAX_AGE_MINUTES));

  try {
    program.parse(argv, { from: "user" });
  } catch (e) {
    return (e as { exitCode?: number })?.exitCode ?? 1;
  }
  const opts = program.opts<{ config: string; env?: string; maxAgeMinutes: string }>();

  const maxAgeMinutes = Number(opts.maxAgeMinutes);
  if (opts.maxAgeMinutes.trim() === "" || !Number.isFinite(maxAgeMinutes) || maxAgeMinutes <= 0) {
    console.error(`Invalid --max-age-minutes "${opts.maxAgeMinutes}": must be a number above 0`);
    return 2;
  }

  // The modules' own warnings (e.g. an outdated config key) go to stderr; stdout is the report.
  const logger = pino({ level: "warn" }, pino.destination({ dest: 2, sync: true }));
  try {
    const provider = new CtAuthProvider(opts.config, opts.env, logger);
    checkCachePaths(provider.cachePaths(), logger);
    const statuses = await provider.snapshotStatuses();
    if (statuses.length === 0) {
      console.error("No module with a snapshot to check in this config");
      return 1;
    }
    let healthy = true;
    for (const { module, status } of statuses) {
      const { ok, line } = describe(module, status, maxAgeMinutes);
      healthy &&= ok;
      process.stdout.write(`${line}\n`);
    }
    return healthy ? 0 : 1;
  } catch (e) {
    console.error(`health check failed: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}
