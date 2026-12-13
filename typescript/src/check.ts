import { Command } from "commander";
import pino from "pino";
import { CtAuthProvider } from "./core/CtAuthProvider.js";

/**
 * Runs `check`; argv are the arguments after the word "check". The start check of ct-radius-server (docker/Dockerfile):
 * loads the config and every module's keys and passphrases, without any ChurchTools or backend call, and writes one
 * line, so a missing or wrong passphrase shows up in `docker compose logs` at start, not only at the first member
 * login. Never prints a value. Returns 0 if everything loads, 1 otherwise.
 */
export async function runCheck(argv: string[]): Promise<number> {
  const program = new Command();
  program
    .name("check")
    .exitOverride()
    .configureOutput({ writeErr: (s) => console.error(s.trim()) })
    .requiredOption("--config <path>", "Path to your ChurchTools config file")
    .option("--env <path>", "Path to your .env file");

  try {
    program.parse(argv, { from: "user" });
  } catch (e) {
    return (e as { exitCode?: number })?.exitCode ?? 1;
  }
  const opts = program.opts<{ config: string; env?: string }>();

  // The modules' own warnings (e.g. an outdated config key) go to stderr.
  const logger = pino({ level: "warn" }, pino.destination({ dest: 2, sync: true }));
  try {
    const provider = new CtAuthProvider(opts.config, opts.env, logger);
    await provider.checkCredentials();
    process.stdout.write("ct-radius check: OK, the keys and passphrases for member logins load\n");
    return 0;
  } catch (e) {
    console.error(`ct-radius check failed: ${e instanceof Error ? e.message : String(e)}; member logins are rejected until this is fixed`);
    return 1;
  }
}
