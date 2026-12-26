import { CtAuthProvider } from "./core/CtAuthProvider.js";
import { RejectResponse } from "./types/RadiusResponse.js";
import { AuthenticationError } from "./errors/AuthenticationError.js";
import pino from "pino";

/** Logs without ever throwing: the answer to FreeRADIUS must not depend on the log (disk full). */
function bestEffort(log: () => void): void {
    try {
        log();
    } catch {
        // nothing to do: the log is gone, the answer is what counts
    }
}

export async function authenticateUser(config: string, env: string, username: string, logger: pino.Logger): Promise<number> {

    // Firstly, check that the logger is valid
    // All other checks are left to the CtAuthProvider class
    if (!logger) {
        console.log("Auth-Type := Reject");
        console.error("Internal Error: Logger instance is undefined or null but logger is required.");
        return 1;
    }


    try {

        const ct = new CtAuthProvider(config, env, logger);
        // authorize() returns a RadiusResponse instance (Accept, Reject, Challenge)
        const response = await ct.authorize(username);

        // Print RADIUS-compatible output
        console.log(response.toString());
        bestEffort(() => logger.info(`Forwarded response to user ${username}.`));

        // Everything is fine - exit with 0
        return 0;

    } catch (err: unknown) {

        if (err instanceof AuthenticationError) {
            // A malformed username: a decision, not a failure. Exit code 0, or FreeRADIUS ignores the marker line.
            console.log(new RejectResponse().decidedFor(null).toString());
            const message = err.message;
            bestEffort(() => logger.warn(`Authentication Error: ${message}`));
            return 0;
        }

        // Some internal error → Reject without the marker, exit code 1
        console.log(new RejectResponse().toString());
        const message = err instanceof Error ? err.message : String(err);
        bestEffort(() => logger.error(`Internal Error: ${message}`));
        return 1;

    }

}