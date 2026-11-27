import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inspect } from "node:util";
import { createServer } from "node:net";
import { Writable } from "node:stream";
import pino from "pino";
import { createChurchToolsClient } from "../../src/core/churchtoolsSetup.js";
import { FakeChurchTools } from "../fakes/FakeChurchTools.js";
import { makeTestCa, trustTestCa } from "../fakes/testCa.js";

const SENTINEL = "SENTINEL-ct-token-7f3a";
const TIMEOUT_MS = 200;

let fake: FakeChurchTools;
let restore: () => void;
let closedPortUrl: string;

beforeAll(async () => {
  const ca = makeTestCa();
  restore = trustTestCa(ca.caPem);
  fake = await FakeChurchTools.start({ caServer: ca.serverOptions(["127.0.0.1"]), token: SENTINEL });
  fake.forceStatus("/leak/401", 401);
  fake.forceStatus("/leak/403", 403);
  fake.forceStatus("/leak/404", 404);
  fake.forceStatus("/leak/500", 500);
  fake.stall("/leak/stall");
  // a port nobody listens on: bind, note the number, close
  const probe = createServer();
  await new Promise<void>((r) => probe.listen(0, "127.0.0.1", r));
  const port = (probe.address() as { port: number }).port;
  await new Promise<void>((r) => probe.close(() => r()));
  closedPortUrl = `https://127.0.0.1:${port}`;
});
afterAll(async () => {
  await fake.stop();
  restore();
});

function circularSafeStringify(value: unknown): string {
  const seen = new WeakSet<object>();
  return JSON.stringify(value, (_key, v) => {
    if (typeof v === "object" && v !== null) {
      if (seen.has(v)) return "[Circular]";
      seen.add(v);
    }
    return v;
  });
}

function loggedByPino(e: unknown): string {
  let out = "";
  const sink = new Writable({
    write(chunk, _enc, cb) {
      out += chunk.toString();
      cb();
    }
  });
  pino(sink).error({ err: e }, "x");
  return out;
}

function assertNoToken(e: unknown): void {
  const renderings: Record<string, string> = {
    json: circularSafeStringify(e),
    inspect: inspect(e, { depth: 10 }),
    string: String(e),
    pinoSerializer: circularSafeStringify(pino.stdSerializers.err(e as Error)),
    pinoLine: loggedByPino(e)
  };
  for (const [name, text] of Object.entries(renderings)) {
    expect(text, name).not.toContain(SENTINEL);
    expect(text, name).not.toContain("Login SENTINEL");
    expect(text, name).not.toContain("Bearer " + SENTINEL);
    expect(text.toLowerCase(), name).not.toMatch(/"?authorization"?\s*[:=]/);
  }
}

async function failure(url: string, path: string): Promise<unknown> {
  const client = createChurchToolsClient(url, SENTINEL, TIMEOUT_MS);
  try {
    await client.get(path);
  } catch (e) {
    return e;
  }
  throw new Error("expected the request to fail");
}

describe("the ChurchTools client leaks no token in a failed request", () => {
  for (const status of [401, 403, 404, 500]) {
    it(`no token in a failed request's error: ${status}`, async () => {
      assertNoToken(await failure(fake.url, `/leak/${status}`));
    });
  }

  it("no token in a failed request's error: timeout", async () => {
    assertNoToken(await failure(fake.url, "/leak/stall"));
  });

  it("no token in a failed request's error: connection refused", async () => {
    assertNoToken(await failure(closedPortUrl, "/leak/refused"));
  });

  it("the token is still sent", async () => {
    fake.addPerson({ id: 1, username: "u1" });
    const client = createChurchToolsClient(fake.url, SENTINEL, 5000);
    await client.get("/persons");
    expect(fake.seenAuthorizations()).toContain(`Login ${SENTINEL}`);
  });
});
