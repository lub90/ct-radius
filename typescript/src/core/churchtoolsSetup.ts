import { createRequire } from "module";
import { createClient } from "ct-utils";

const require = createRequire(import.meta.url);

// Import ChurchTools (CommonJS)
const { ChurchToolsClient, deactivateLogging } = require("@churchtools/churchtools-client");

// Disable ChurchTools logging - yet this function is very buggy and will still print warnings to stderr, but stdout is all that matters for FreeRADIUS
deactivateLogging();

// Optional: silence everything from churchtools if you ever want to
/*
const originalWarn = console.warn;
console.warn = (...args) => {
  const msg = args.join(" ");
  if (msg.includes("ChurchTools Client:")) return;
  originalWarn(...args);
};
*/

export type ChurchToolsClientType = InstanceType<typeof ChurchToolsClient>;

/** The part of the (private) axios instance used here. */
interface AxiosLike {
  interceptors: { response: { use(onFulfilled: undefined, onRejected: (e: unknown) => unknown): number } };
}

/**
 * Removes the `cause` of a rejected request. The client's timeout error (`Request timed out`) carries the aborted
 * request as `cause` (a CanceledError with its axios config and the live ClientRequest, both holding the
 * Authorization header), which ct-utils' own strip does not reach. The error's message and code stay.
 */
function dropCause(error: unknown): unknown {
  if (typeof error === "object" && error !== null && "cause" in error) {
    try {
      delete (error as { cause?: unknown }).cause;
    } catch {
      /* fall through */
    }
    if ("cause" in error) {
      try {
        Object.defineProperty(error, "cause", { value: undefined, configurable: true });
      } catch {
        /* nothing more to do */
      }
    }
  }
  return Promise.reject(error);
}

/**
 * Creates the ChurchTools client of ct-utils, which authenticates every request with the "Login <token>" header
 * and strips that header and the live request objects from every error it rejects with, so a failed request
 * cannot leak the token into a log. On top of that the error's `cause` is dropped (see dropCause).
 * `requestTimeoutMs` aborts a single request after that long (the client's own default is 15 s).
 */
export function createChurchToolsClient(serverUrl: string, loginToken: string, requestTimeoutMs?: number): ChurchToolsClientType {
  const client = createClient({ baseUrl: serverUrl, loginToken, ...(requestTimeoutMs !== undefined ? { timeoutMs: requestTimeoutMs } : {}) });
  (client as unknown as { ax: AxiosLike }).ax.interceptors.response.use(undefined, dropCause);
  return client;
}
