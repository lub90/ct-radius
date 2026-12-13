import { createRequire } from "module";
import { createClient } from "ct-utils";

const require = createRequire(import.meta.url);

// Import ChurchTools (CommonJS)
const { deactivateLogging } = require("@churchtools/churchtools-client");

// Disable ChurchTools logging - yet this function is very buggy and will still print warnings to stderr, but stdout is all that matters for FreeRADIUS
deactivateLogging();

/** The typed client of ct-utils (`require()` above is untyped, so the type must not come from it). */
export type ChurchToolsClientType = ReturnType<typeof createClient>;

/**
 * Creates the ChurchTools client of ct-utils (>= 0.1.1), which authenticates every request with the "Login <token>"
 * header. Every error it rejects with is scrubbed by ct-utils: no request body, no session headers (the token
 * included), no request objects, no `cause`, so a failed request cannot leak the token into a log.
 * `requestTimeoutMs` aborts a single request after that long (the client's own default is 15 s).
 */
export function createChurchToolsClient(serverUrl: string, loginToken: string, requestTimeoutMs?: number): ChurchToolsClientType {
  return createClient({ baseUrl: serverUrl, loginToken, ...(requestTimeoutMs !== undefined ? { timeoutMs: requestTimeoutMs } : {}) });
}
