// churchtools-setup.js
import { createRequire } from "module";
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

/**
 * Creates a ChurchTools client that authenticates every request with the
 * "Login <token>" header. Built without a login token on purpose, so the client
 * does not run the 401 -> whoami?login_token re-login. `requestTimeoutMs` aborts a
 * single request after that long (the client's own default is 15 s).
 */
export function createChurchToolsClient(serverUrl: string, loginToken: string, requestTimeoutMs?: number): ChurchToolsClientType {
  const client = new ChurchToolsClient(serverUrl);
  client.ax.defaults.headers.common["Authorization"] = "Login " + loginToken;
  client.setNeedsAuthentication(true);
  if (requestTimeoutMs !== undefined) client.setRequestTimeout(requestTimeoutMs);
  return client;
}

export { ChurchToolsClient };
