import { existsSync } from "fs";
import { Command } from "commander";
import pino from "pino";
import { CtAuthProvider } from "./core/CtAuthProvider.js";
import { checkCachePaths } from "./cachePaths.js";

/** The job may wait longer for ChurchTools than a login (no FreeRADIUS timeout behind it). */
export const JOB_REQUEST_TIMEOUT_MS = 30_000;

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
    if (opts.env !== undefined && !existsSync(opts.env)) {
      // An old setup/refresh-now.sh passes --env /ct-radius/.env, which ct-radius-refresh no longer has.
      throw new Error(
        `Env file not found at path: ${opts.env}. ct-radius-refresh gets CT_SERVER_URL and CT_API_TOKEN from its ` +
        "environment and has no .env: copy the new setup/refresh-now.sh and setup/docker-compose.yml into the " +
        "container's folder (docs/setup.md, upgrade checklist)",
      );
    }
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
