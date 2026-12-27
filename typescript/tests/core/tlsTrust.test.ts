import { afterAll, beforeAll, describe, expect, it } from "vitest";
import crypto from "node:crypto";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import pino from "pino";
import { createChurchToolsClient } from "../../src/core/churchtoolsSetup.js";
import { BackendError, PassStoreBackendClient } from "../../src/core/modules/ct-groups/PassStoreBackendClient.js";
import { makeTestCa, trustTestCa } from "../fakes/testCa.js";

/**
 * Both HTTPS clients check the server's certificate, and the backend client doesn't follow a redirect. Real servers
 * and the real clients, nothing mocked: the tests fail when a change or a dependency update switches a check off.
 */

const TIMEOUT_MS = 3000;
const TOKEN = "tls-test-token";

interface TestServer {
  url: string;
  /** The Authorization header of every request that got through the TLS handshake. */
  seen: Array<string | undefined>;
  server: Server;
}

const servers: TestServer[] = [];

async function start(tls: { key: string; cert: string }, redirect?: { status: number; to: () => string }): Promise<TestServer> {
  const seen: Array<string | undefined> = [];
  const server = createServer(tls, (req, res) => {
    seen.push(req.headers.authorization);
    if (redirect) {
      res.writeHead(redirect.status, { location: redirect.to() + (req.url ?? "") });
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ data: { id: 1 }, secondaryPwd: "encrypted" }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const entry = { url: `https://127.0.0.1:${(server.address() as AddressInfo).port}`, seen, server };
  servers.push(entry);
  return entry;
}

let restore: () => void;
let trusted: TestServer;
let unknownCa: TestServer;
let wrongHost: TestServer;

const ca = makeTestCa();
const ownCert = ca.serverOptions(["127.0.0.1"]);

beforeAll(async () => {
  restore = trustTestCa(ca.caPem);
  trusted = await start(ownCert);
  unknownCa = await start(makeTestCa().serverOptions(["127.0.0.1"]));
  wrongHost = await start(ca.serverOptions(["other.example"]));
});
afterAll(async () => {
  for (const { server } of servers) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  restore();
});

const { privateKey } = crypto.generateKeyPairSync("ed25519");
const clients = {
  "ChurchTools client": (url: string): Promise<unknown> => createChurchToolsClient(url, TOKEN, TIMEOUT_MS).get("/whoami"),
  "backend client": (url: string): Promise<unknown> =>
    new PassStoreBackendClient(url, "ct-radius", privateKey, pino({ level: "silent" }), TIMEOUT_MS).getEncryptedPwd(1),
};

/** The error of the call as one text: the message, the code and the causes. */
async function failure(call: Promise<unknown>): Promise<string> {
  try {
    await call;
  } catch (e) {
    const parts: string[] = [];
    for (let x = e as { message?: string; code?: string; cause?: unknown } | undefined; x; x = x.cause as typeof x) parts.push(`${x.code ?? ""} ${x.message ?? ""}`);
    return parts.join(" | ");
  }
  throw new Error("expected the request to fail");
}

describe.each(Object.entries(clients))("%s", (_name, request) => {
  it("sends its credentials to a server with a trusted certificate", async () => {
    const before = trusted.seen.length;
    await request(trusted.url);
    expect(trusted.seen).toHaveLength(before + 1);
    expect(trusted.seen.at(-1)).toMatch(/^(Login|Bearer) \S+$/);
  });

  it("refuses a certificate of an unknown CA and sends nothing", async () => {
    expect(await failure(request(unknownCa.url))).toMatch(/UNABLE_TO_VERIFY_LEAF_SIGNATURE|unable to verify/i);
    expect(unknownCa.seen).toEqual([]);
  });

  it("refuses a certificate for another host name and sends nothing", async () => {
    expect(await failure(request(wrongHost.url))).toMatch(/ERR_TLS_CERT_ALTNAME_INVALID|does not match certificate/i);
    expect(wrongHost.seen).toEqual([]);
  });
});

describe("backend client: redirect", () => {
  it.each([301, 302, 303, 307, 308])("a real %i answer is an error, the token goes nowhere else", async (status) => {
    const target = await start(ownCert);
    const redirecting = await start(ownCert, { status, to: () => target.url });
    const sameHost: TestServer = await start(ownCert, { status, to: () => `${sameHost.url}/moved` });
    for (const from of [redirecting, sameHost]) {
      const error = await clients["backend client"](from.url).then(() => null, (e: unknown) => e);
      expect(error).toBeInstanceOf(BackendError);
      expect(String((error as Error).message)).not.toMatch(/timeout|timed out/i);
      expect(from.seen).toHaveLength(1);
    }
    expect(target.seen).toEqual([]);
  });
});

describe("ChurchTools client: redirect", () => {
  it.each([301, 302, 303, 307, 308])("a %i to another server doesn't take the token along", async (status) => {
    const target = await start(ownCert);
    const redirecting = await start(ownCert, { status, to: () => target.url });
    await clients["ChurchTools client"](redirecting.url).catch(() => undefined);
    expect(redirecting.seen.at(-1)).toBe(`Login ${TOKEN}`);
    // Followed or not: the other server never sees the token
    for (const credentials of target.seen) expect(credentials ?? "").not.toContain(TOKEN);
  });
});
