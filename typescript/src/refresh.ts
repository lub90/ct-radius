import { Command } from "commander";
import pino from "pino";
import { resolve } from "path";
import { CtAuthProvider } from "./core/CtAuthProvider.js";

/** The job may wait longer for ChurchTools than a login (no FreeRADIUS timeout behind it). */
export const JOB_REQUEST_TIMEOUT_MS = 30_000;
/** Where both containers share the cache files (setup/docker-compose.yml). */
export const SHARED_CACHE_DIR = "/ct-radius/cache/";

/**
 * Throws if two modules use one cache file (their snapshots would overwrite each other); warns
 * for a cache file outside the shared volume (the login container wouldn't see the job's work).
 */
function checkCachePaths(paths: { module: string; path: string }[], logger: pino.Logger): void {
  const seen = new Map<string, string>();
  for (const { module, path } of paths) {
    const resolved = resolve(path);
    const other = seen.get(resolved);
    if (other !== undefined) {
      throw new Error(`${other} and ${module} use the same cache file ${resolved}; give each module its own file`);
    }
    seen.set(resolved, module);
    if (!resolved.startsWith(SHARED_CACHE_DIR)) {
      logger.warn(
        `Cache file of ${module} (${path}) is not under ${SHARED_CACHE_DIR}; the login container only sees the job's snapshots on the shared volume`
      );
    }
  }
}

function createRefreshLogger(logPath?: string): pino.Logger {
  // Synchronous destination: nothing is lost when the process ends. Without --log: stdout.
  const destination = pino.destination({ dest: logPath ?? 1, sync: true });
  return pino(
    {
      level: "info",
      timestamp: () => `,"time":"${new Date().toISOString()}"`,
      formatters: {
        level(label, number) {
          return { level: label.toUpperCase(), levelNum: number };
        },
      },
    },
    destination,
  );
}

/** Runs `refresh`; argv are the arguments after the word "refresh". Returns the exit code. */
export async function runRefresh(argv: string[]): Promise<number> {
  const program = new Command();
  program
    .name("refresh")
    .exitOverride()
    .configureOutput({ writeErr: (s) => console.error(s.trim()) })
    .requiredOption("--config <path>", "Path to your ChurchTools config file")
    .option("--env <path>", "Path to your .env file")
    .option("--log <path>", "Path to your log file (default: stdout)");

  try {
    program.parse(argv, { from: "user" });
  } catch (e) {
    // commander reports --help as exit code 0
    return (e as { exitCode?: number })?.exitCode ?? 1;
  }
  const opts = program.opts<{ config: string; env?: string; log?: string }>();

  const logger = createRefreshLogger(opts.log);
  try {
    const provider = new CtAuthProvider(opts.config, opts.env, logger, { requestTimeoutMs: JOB_REQUEST_TIMEOUT_MS });
    checkCachePaths(provider.cachePaths(), logger);
    const results = await provider.refreshAll();
    return results.every((r) => r.ok) ? 0 : 1;
  } catch (e) {
    logger.error(`refresh failed: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  } finally {
    logger.flush();
  }
}
