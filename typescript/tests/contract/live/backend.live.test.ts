import crypto from "node:crypto";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { signTestToken } from "../../fakes/FakeBackend.js";
import { backendCases } from "../cases/backend.cases.js";
import type { BackendTarget } from "../cases/types.js";
import { PassStoreBackendClient } from "../../../src/core/modules/ct-groups/PassStoreBackendClient.js";
import { Cleanup } from "./cleanup.js";
import { guarded } from "./redact.js";
import { mintUserToken, probeEntry, routedFetch, startSandbox, type Sandbox } from "./sandbox.js";
import { loadContractEnv } from "./setup.js";
import pino from "pino";
import { createMachineToken } from "../../../src/core/modules/ct-groups/MachineToken.js";

/**
 * ct-radius' backend contract cases against ct-pass-store's backend at the pinned commit, run locally as its contract
 * sandbox against the test instance. `PassStoreBackendClient` is given the instance's real `backendUrl` (so `aud`
 * matches what the backend expects); `fetch` sends requests below it to the sandbox and refuses anything else on
 * that origin, so the deployed backend is never called. Two machine clients made for this run (key pairs in memory
 * only): one with `entries:read`, one with none. The first normal fixture user's entry is written through the sandbox
 * with a user token signed with the sandbox's per-run secret, and deleted again.
 */
vi.setConfig({ testTimeout: 60_000, hookTimeout: 300_000 });

const env = loadContractEnv();
const { backendUrl, settingsCategoryId, keyBytes } = inject("instance");
const cleanup = new Cleanup();
const realFetch = globalThis.fetch;
const READER = "ct-radius-contract";
const LIMITED = "ct-radius-contract-limited";
const reader = crypto.generateKeyPairSync("ed25519").privateKey;
const limited = crypto.generateKeyPairSync("ed25519").privateKey;
let sandbox: Sandbox | null = null;
let target: BackendTarget | null = null;

async function entryCall(method: "PUT" | "DELETE", jwtSecret: string): Promise<Response> {
  return fetch(`${backendUrl}/v1/entries/${env.normal.id}`, {
    method,
    headers: {
      Authorization: `Bearer ${mintUserToken(jwtSecret, env.normal.id, env.normal.username)}`,
      Accept: "application/json",
      "Content-Type": "application/json"
    },
    body: "{}"
  });
}

beforeAll(() =>
  guarded(async () => {
    sandbox = await startSandbox({
      sandboxDir: env.sandboxDir,
      apiUrl: env.apiUrl,
      apiToken: env.apiToken,
      machineClients: [
        { id: READER, key: reader, permissions: ["entries:read"] },
        { id: LIMITED, key: limited, permissions: [] }
      ],
      // the user's own PUT and DELETE without a primary password, so no ChurchTools login is spent on them
      settings: { categoryId: settingsCategoryId, requirePasswordForPasswordChange: false }
    });
    const box = sandbox;
    cleanup.add("backend sandbox stopped, its folder deleted", () => box.stop());
    vi.stubGlobal("fetch", routedFetch(backendUrl, box.url, realFetch));
    cleanup.add("fetch restored", async () => void vi.unstubAllGlobals());

    // The global setup made sure the user has no entry, so whatever is there after this is the run's own.
    cleanup.add(`entry of the first normal fixture user deleted`, async () => {
      const d = await entryCall("DELETE", box.jwtSecret);
      await d.arrayBuffer();
      if (d.status !== 204 && d.status !== 404) throw new Error(`DELETE answered ${d.status}`);
      const after = await probeEntry(fetch, backendUrl, await createMachineToken(reader, READER, backendUrl), env.normal.id);
      if (after.slug !== "entry-not-found") throw new Error(`the entry still answers ${after.status} ${after.slug ?? ""}`);
    });
    const put = await entryCall("PUT", box.jwtSecret);
    // a generated password comes back once (200); it is not read, kept or printed
    await put.arrayBuffer();
    if (put.status !== 200 && put.status !== 204) throw new Error(`writing the fixture user's entry answered ${put.status}`);

    target = {
      backendUrl,
      clientId: READER,
      key: reader,
      unknownKey: crypto.generateKeyPairSync("ed25519").privateKey,
      noPermissionClientId: LIMITED,
      noPermissionKey: limited,
      personWithEntry: env.normal.id,
      personWithoutEntry: env.persons.active,
      unknownPersonId: env.persons.deleted,
      signRaw: (claims) =>
        signTestToken(reader, READER, {
          aud: claims.aud ?? backendUrl,
          ...(claims.expSecondsFromNow !== undefined ? { expSecondsFromNow: claims.expSecondsFromNow } : {})
        })
    };
  })
);

afterAll(async () => {
  const failures = await cleanup.run();
  if (cleanup.done.length > 0) console.info(`[contract cleanup] ${cleanup.done.join("; ")}`);
  if (failures.length > 0) {
    console.error(`[contract cleanup] WARNING, check the instance by hand: ${failures.join("; ")}`);
    throw new Error(`Cleanup failed: ${failures.join("; ")}`);
  }
});

describe("backend contract cases against ct-pass-store's sandbox on the test instance", () => {
  for (const c of backendCases) {
    it(c.name, () =>
      guarded(async () => {
        if (!target) throw new Error("set-up failed");
        await c.run(target);
      })
    );
  }

  it("the entry on the instance decodes to the size of the instance's encryption key", () =>
    guarded(async () => {
      if (!target) throw new Error("set-up failed");
      const client = new PassStoreBackendClient(backendUrl, READER, reader, pino({ level: "silent" }), 10_000);
      const pwd = await client.getEncryptedPwd(env.normal.id);
      expect(typeof pwd).toBe("string");
      expect(Buffer.from(pwd!, "base64").length).toBe(keyBytes);
    })
  );
});
