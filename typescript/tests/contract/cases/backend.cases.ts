import { expect } from "vitest";
import pino from "pino";
import { CT_GROUPS } from "../../../src/core/modules/ct-groups/constants.js";
import { BackendError, PassStoreBackendClient } from "../../../src/core/modules/ct-groups/PassStoreBackendClient.js";
import type { BackendTarget, ContractCase } from "./types.js";

const logger = pino({ level: "silent" });
const clientOf = (t: BackendTarget, id = t.clientId, key = t.key): PassStoreBackendClient =>
  new PassStoreBackendClient(t.backendUrl, id, key, logger);

async function rejection(p: Promise<unknown>): Promise<BackendError> {
  const e = await p.then(
    (v) => {
      throw new Error(`Expected a BackendError, got ${JSON.stringify(v)}`);
    },
    (err: unknown) => err
  );
  expect(e).toBeInstanceOf(BackendError);
  return e as BackendError;
}

/** A token the client cannot produce (wrong aud, expired) is sent by hand; the backend must refuse it with a 401 problem. */
async function rawRefusal(t: BackendTarget, token: string, slug: string): Promise<void> {
  const res = await fetch(`${t.backendUrl.replace(/\/+$/, "")}/v1/entries/${t.personWithEntry}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" }
  });
  expect(res.status).toBe(401);
  expect(res.headers.get("content-type") ?? "").toMatch(/^application\/problem\+json/);
  const body = (await res.json()) as { type?: string; secondaryPwd?: unknown };
  expect(CT_GROUPS.PROBLEM_TYPE_BASES.map((base) => base + slug)).toContain(body.type);
  expect(body.secondaryPwd).toBeUndefined();
}

export const backendCases: ContractCase<BackendTarget>[] = [
  {
    name: "existing entry returns a non-empty base64 secondaryPwd",
    async run(t) {
      const pwd = await clientOf(t).getEncryptedPwd(t.personWithEntry);
      expect(typeof pwd).toBe("string");
      expect(pwd).toMatch(/^[A-Za-z0-9+/]+={0,2}$/);
    }
  },
  {
    name: "person without entry → undefined (entry-not-found)",
    async run(t) {
      expect(await clientOf(t).getEncryptedPwd(t.personWithoutEntry)).toBeUndefined();
    }
  },
  {
    name: "unknown person → undefined (person-not-found)",
    async run(t) {
      expect(await clientOf(t).getEncryptedPwd(t.unknownPersonId)).toBeUndefined();
    }
  },
  {
    name: "unknown key → BackendError, never undefined",
    async run(t) {
      const e = await rejection(clientOf(t, t.clientId, t.unknownKey).getEncryptedPwd(t.personWithEntry));
      expect(e.status).toBe(401);
      expect(e.problemSlug).toBe("invalid-token");
    }
  },
  {
    name: "wrong aud → BackendError",
    async run(t) {
      await rawRefusal(t, await t.signRaw({ aud: "https://other.example" }), "invalid-token");
    }
  },
  {
    name: "expired token → BackendError",
    async run(t) {
      await rawRefusal(t, await t.signRaw({ expSecondsFromNow: -3600 }), "token-expired");
    }
  },
  {
    name: "client without entries:read → BackendError",
    async run(t) {
      // Both an entry that exists and one that does not: a client without the permission learns nothing.
      for (const id of [t.personWithEntry, t.personWithoutEntry, t.unknownPersonId]) {
        const e = await rejection(clientOf(t, t.noPermissionClientId, t.noPermissionKey).getEncryptedPwd(id));
        expect(e.status).toBe(403);
        expect(e.problemSlug).toBe("forbidden");
      }
    }
  }
];
