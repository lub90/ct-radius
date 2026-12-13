import { Command } from "commander";
import pino from "pino";
import { authenticateUser } from "./authenticateUser.js";
import { runKeygen } from "./keygen.js";
import { runRefresh } from "./refresh.js";
import { runHealth } from "./health.js";
import { runCheck } from "./check.js";
import { installLockReleaseOnSignals } from "./core/cache/RefreshLock.js";

export async function main() {
    if (process.argv[2] === "keygen") {
        process.exit(await runKeygen(process.argv.slice(3)));
    }
    // Reads the snapshots only and takes no refresh lock (the healthcheck of ct-radius-refresh)
    if (process.argv[2] === "health") {
        process.exit(await runHealth(process.argv.slice(3)));
    }

    // Loads keys and passphrases once at the start of ct-radius-server (docker/Dockerfile); no network call
    if (process.argv[2] === "check") {
        process.exit(await runCheck(process.argv.slice(3)));
    }

    // FreeRADIUS kills a slow login with SIGTERM, which skips `finally`: release a held refresh lock first.
    installLockReleaseOnSignals();

    if (process.argv[2] === "refresh") {
        process.exit(await runRefresh(process.argv.slice(3)));
    }

    const program = new Command();

    // Custom error handling
    program.configureOutput({
        writeErr: (str) => {
            console.log("Auth-Type := Reject");
            console.error("Internal Error:", str.trim());
            process.exit(1);
        }
    });

    // Command line arguments definition
    program
        .name("churchtools-radius-auth")
        .description("ChurchTools RADIUS Authenticator")
        .option("--log <path>", "Path to your log file")
        .requiredOption("--config <path>", "Path to your ChurchTools config file")
        .option("--env <path>", "Path to your .env file")
        .requiredOption("--username <name>", "Username for authentication");

    // Parse arguments
    program.parse();
    const args = program.opts();

    // Create logger
    const logger = createLogger(args.log);


    /*
     * Setup is finished, now run the real stuff here
     */
    const exitCode = await authenticateUser(args.config, args.env, args.username, logger);
    await safeExit(logger, exitCode);
}



async function safeExit(logger: pino.Logger, code: number) {
    await logger.flush();
    process.exit(code);
}

/**
 * The login's logger. Synchronous destination, as in refresh: a login process lives under a second and writes a few
 * lines, and FreeRADIUS waits for it to exit. A pino.transport worker thread cost ~210 ms between the answer and
 * the exit (measured in the contract run's timing case); a synchronous write costs microseconds and loses nothing.
 */
export function createLogger(logPath?: string) {
    const destination = pino.destination({ dest: logPath ?? "./authorize.log", sync: true });
    // Best effort: a log that can't be written (disk full, file gone) must not turn a login into a Reject or a crash.
    const write = destination.write.bind(destination);
    destination.write = (chunk: string) => {
        try {
            return write(chunk);
        } catch {
            return true;
        }
    };
    destination.on("error", () => {});

    return pino(
        {
            level: "info",
            timestamp: () => `,"time":"${new Date().toISOString()}"`,
            formatters: {
                level(label, number) {
                    return { level: label.toUpperCase(), levelNum: number };
                }
            }
        },
        destination
    );
}


// Run main if executed directly
if (import.meta.url === `file://${process.argv[1]}`) {
    await main();
}
