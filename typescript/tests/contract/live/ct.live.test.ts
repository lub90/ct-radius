import crypto from "node:crypto";
import pino from "pino";
import { afterAll, beforeAll, describe, it, vi } from "vitest";
import { createChurchToolsClient } from "../../../src/core/churchtoolsSetup.js";
import { loadGroupsSnapshot } from "../../../src/core/modules/ct-groups/loadGroupsSnapshot.js";
import { loadGuestsSnapshot } from "../../../src/core/modules/ct-guests/loadGuestsSnapshot.js";
import { ctCases } from "../cases/ct.cases.js";
import type { CtTarget } from "../cases/types.js";
import { Cleanup } from "./cleanup.js";
import { CtSession, EXTENSION_KEY, GUEST_CATEGORY, InstancePrerequisiteError, prepareInstance } from "./instance.js";
import { guarded, knownSecrets, redact, redactError } from "./redact.js";
import { ContractSetupError, loadContractEnv } from "./setup.js";

/**
 * ct-radius' ChurchTools contract cases against the test instance, with the service user's login token
 * (`serviceToken` of contract.local.json) as ct-radius uses its own. The admin (its own login token, checked with `/whoami`) sets up a temporary group, a guest value and,
 * when the ct-radius extension isn't installed, a temporary module (instance.ts); all of it is removed afterwards.
 */
vi.setConfig({ testTimeout: 120_000, hookTimeout: 600_000 });

const env = loadContractEnv();
const cleanup = new Cleanup();
const silent = pino({ level: "silent" });
let target: CtTarget | null = null;

beforeAll(() =>
  guarded(async () => {
    const client = createChurchToolsClient(env.root, env.apiToken, 30_000);
    const me: any = await client.get("/whoami");
    const servicePersonId = Number(me?.id);
    if (!Number.isSafeInteger(servicePersonId) || servicePersonId <= 0) throw new Error("GET /whoami with the service token gave no person id");
    const admin = new CtSession(env.root, env.admin.token);
    if ((await admin.whoamiId()) !== env.admin.id) throw new Error(`contract: the admin token is not person ${env.admin.id}`);
    let prepared;
    try {
      prepared = await prepareInstance(admin, cleanup, { activePersonId: env.normal.id, waitingPersonId: env.second.id, servicePersonId });
    } catch (e) {
      if (e instanceof InstancePrerequisiteError) throw new ContractSetupError(e.missing);
      throw e;
    }
    // A module this run created is only usable when the service user can see its categories.
    if (prepared.moduleCreated) {
      const cats: any[] = await client.get(`/custommodules/${prepared.moduleId}/customdatacategories`).catch(() => []);
      if (!cats.some((c) => c.name === GUEST_CATEGORY)) {
        throw new ContractSetupError([
          "install the ct-radius extension on the instance: the temporary ctradius module was created, but the service user can't see its categories"
        ]);
      }
    }
    target = {
      client,
      badTokenClient: createChurchToolsClient(env.root, crypto.randomBytes(24).toString("hex"), 30_000),
      group: { id: prepared.groupId, activePersonId: env.normal.id, waitingPersonId: env.second.id },
      deletedGroupId: prepared.deletedGroupId,
      extensionKey: EXTENSION_KEY,
      guestCategoryShorty: GUEST_CATEGORY,
      guestValueName: prepared.guestValueName,
      storeGuestText: prepared.storeGuestText,
      deleteGuestValue: prepared.deleteGuestValue,
      usernameFieldName: "cmsUserId"
    };
  })
);

afterAll(async () => {
  if (target) await guarded(() => measure(target!)).catch((e) => console.error(`[contract measurements] failed: ${(e as Error).message}`));
  const failures = await cleanup.run();
  if (cleanup.done.length > 0) console.info(`[contract cleanup] ${cleanup.done.join("; ")}`);
  if (failures.length > 0) {
    console.error(`[contract cleanup] WARNING, check the instance by hand: ${failures.join("; ")}`);
    throw new Error(`Cleanup failed: ${failures.join("; ")}`);
  }
});

describe("ChurchTools contract cases against the test instance", () => {
  for (const c of ctCases) {
    it(c.name, () =>
      guarded(async () => {
        if (!target) throw new Error("set-up failed");
        await c.run(target);
      })
    );
  }
});

/** Shape of a JSON value: key → type, one level deep (no values). */
function shape(data: unknown): string {
  if (data === null || typeof data !== "object") return typeof data;
  if (Array.isArray(data)) return `array(${data.length})`;
  return `{ ${Object.entries(data)
    .map(([k, v]) => `${k}: ${v === null ? "null" : Array.isArray(v) ? "array" : typeof v}`)
    .join(", ")} }`;
}

/** Printed (redacted) at the end: refresh duration, person count, ChurchTools' answer to a bad login token. */
async function measure(t: CtTarget): Promise<void> {
  const failed = (e: unknown) => `failed (${redactError(e, knownSecrets()).split("\n")[0]})`;
  let refresh: string;
  let usable = "?";
  let guestCount = "?";
  try {
    const started = performance.now();
    const groups = await loadGroupsSnapshot(t.client, t.usernameFieldName, [t.group.id], silent);
    const guests = await loadGuestsSnapshot(t.client, silent, { allowedVlans: [], vlansRequired: false });
    refresh = `${Math.round(performance.now() - started)} ms`;
    usable = String(Object.keys(groups.entries).length);
    guestCount = String(Object.keys(guests.entries).length);
  } catch (e) {
    refresh = failed(e);
  }
  let total: string;
  try {
    const first: any = await t.client.get("/persons", { limit: 1 }, true);
    total = String(first?.data?.meta?.pagination?.total);
  } catch (e) {
    total = failed(e);
  }

  let bad = "no error";
  try {
    await t.badTokenClient.get("/persons", { limit: 1 });
  } catch (e: any) {
    const data = e?.response?.data;
    const message = typeof data?.message === "string" ? `, message "${data.message}"` : "";
    bad = `status ${e?.response?.status ?? e?.status ?? "none"}, error ${e?.name ?? typeof e}, body ${shape(data)}${message}`;
  }
  const lines = [
    `full refresh (loadGroupsSnapshot with the temporary group + loadGuestsSnapshot): ${refresh}`,
    `persons: ${total} in ChurchTools, ${usable} with a usable username; guests: ${guestCount}`,
    `ChurchTools' answer to an invalid token on GET /persons: ${bad}`
  ];
  console.info(redact(`[contract measurements]\n  ${lines.join("\n  ")}`, knownSecrets()));
}
