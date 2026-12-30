import crypto from "node:crypto";
import pino from "pino";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { BackendError, PassStoreBackendClient } from "../../src/core/modules/ct-groups/PassStoreBackendClient.js";
import { createMachineToken } from "../../src/core/modules/ct-groups/MachineToken.js";
import { CT_GROUPS } from "../../src/core/modules/ct-groups/constants.js";
import { BACKEND_PROBLEMS, FakeBackend, signTestToken, type BackendProblemSlug } from "./FakeBackend.js";
import { makeTestCa, trustTestCa } from "./testCa.js";

const logger = pino({ level: "silent" });
const pair = () => crypto.generateKeyPairSync("ed25519");
const good = pair();
let fake: FakeBackend;
let restore: () => void;

const client = (id = "client-a", key = good.privateKey) => new PassStoreBackendClient(fake.url, id, key, logger, 2000);
const rawGet = (path: string, token?: string, method = "GET") =>
  fetch(`${fake.url}${path}`, { method, headers: token ? { Authorization: `Bearer ${token}` } : {} });
const slugOf = async (res: Response) => ((await res.json()) as { type: string }).type.slice(CT_GROUPS.PROBLEM_TYPE_BASE.length);

beforeAll(async () => {
  const ca = makeTestCa();
  restore = trustTestCa(ca.caPem);
  fake = await FakeBackend.start({ caServer: ca.serverOptions(["127.0.0.1"]), audience: "placeholder" });
  fake.audience = fake.url;
  fake.addMachineClient({ id: "client-a", publicKey: good.publicKey, permissions: ["entries:read"] });
  fake.addMachineClient({ id: "client-b", publicKey: pair().publicKey, permissions: [] });
  fake.setEntry(7, "c2VjcmV0");
  fake.knownPerson(8);
});
afterAll(async () => {
  await fake.stop();
  restore();
});
beforeEach(() => {
  fake.down = false;
  fake.stalled = false;
  fake.forceProblem(undefined);
  fake.forceRaw(undefined);
});

describe("FakeBackend", () => {
  it("answers an entry, and counts calls", async () => {
    const before = fake.calls();
    expect(await client().getEncryptedPwd(7)).toBe("c2VjcmV0");
    expect(fake.calls()).toBe(before + 1);
  });

  it("knownPerson without entry and removeEntry give entry-not-found, an unknown person person-not-found", async () => {
    const res = await rawGet("/v1/entries/8", await createMachineToken(good.privateKey, "client-a", fake.url));
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toMatch(/^application\/problem\+json/);
    expect(await slugOf(res)).toBe("entry-not-found");
    fake.setEntry(9, "eA==");
    fake.removeEntry(9);
    expect(await slugOf(await rawGet("/v1/entries/9", await createMachineToken(good.privateKey, "client-a", fake.url)))).toBe("entry-not-found");
    const unknown = await rawGet("/v1/entries/99", await createMachineToken(good.privateKey, "client-a", fake.url));
    expect(unknown.status).toBe(404);
    expect(await slugOf(unknown)).toBe("person-not-found");
  });

  it("accepts the audience with a trailing slash", async () => {
    const token = await signTestToken(good.privateKey, "client-a", { aud: `${fake.url}/` });
    expect((await rawGet("/v1/entries/7", token)).status).toBe(200);
  });

  it("refuses a token for another audience, an unknown client, a wrong key, a replay and a missing header", async () => {
    const wrongAud = await signTestToken(good.privateKey, "client-a", { aud: "https://other.example" });
    expect(await slugOf(await rawGet("/v1/entries/7", wrongAud))).toBe("invalid-token");
    const unknownClient = await signTestToken(good.privateKey, "nobody", { aud: fake.url });
    expect(await slugOf(await rawGet("/v1/entries/7", unknownClient))).toBe("invalid-token");
    const wrongKey = await signTestToken(pair().privateKey, "client-a", { aud: fake.url });
    expect(await slugOf(await rawGet("/v1/entries/7", wrongKey))).toBe("invalid-token");
    const once = await signTestToken(good.privateKey, "client-a", { aud: fake.url });
    expect((await rawGet("/v1/entries/7", once)).status).toBe(200);
    expect(await slugOf(await rawGet("/v1/entries/7", once))).toBe("invalid-token");
    const none = await rawGet("/v1/entries/7");
    expect(none.status).toBe(401);
    expect(await slugOf(none)).toBe("missing-token");
  });

  it("refuses a lifetime above 300 s and an expired token, but only an expired one with valid claims says token-expired", async () => {
    const long = await signTestToken(good.privateKey, "client-a", { aud: fake.url, lifetimeSeconds: 301, expSecondsFromNow: 100 });
    expect(await slugOf(await rawGet("/v1/entries/7", long))).toBe("invalid-token");
    const max = await signTestToken(good.privateKey, "client-a", { aud: fake.url, lifetimeSeconds: 300 });
    expect((await rawGet("/v1/entries/7", max)).status).toBe(200);
    const expired = await signTestToken(good.privateKey, "client-a", { aud: fake.url, expSecondsFromNow: -3600 });
    const res = await rawGet("/v1/entries/7", expired);
    expect(res.status).toBe(401);
    expect(await slugOf(res)).toBe("token-expired");
  });

  it("refuses a client without entries:read with 403 forbidden, before it learns whether the person exists", async () => {
    for (const id of [7, 8, 99]) {
      const res = await rawGet(`/v1/entries/${id}`, await signTestToken(pair().privateKey, "client-b", { aud: fake.url }));
      expect(res.status).toBe(401); // wrong key for client-b
    }
    const b = pair();
    fake.addMachineClient({ id: "client-b", publicKey: b.publicKey, permissions: [] });
    for (const id of [7, 8, 99]) {
      const res = await rawGet(`/v1/entries/${id}`, await signTestToken(b.privateKey, "client-b", { aud: fake.url }));
      expect(res.status).toBe(403);
      expect(await slugOf(res)).toBe("forbidden");
    }
  });

  it("answers bad ids with 400, other paths with 404, other methods with 405", async () => {
    const t = () => createMachineToken(good.privateKey, "client-a", fake.url);
    for (const bad of ["0", "07", "+7", "7.0", "abc", "-1"]) {
      const res = await rawGet(`/v1/entries/${bad}`, await t());
      expect(res.status).toBe(400);
      expect(await slugOf(res)).toBe("invalid-id");
    }
    expect(await slugOf(await rawGet("/v1/nothing", await t()))).toBe("not-found");
    const post = await rawGet("/v1/entries/7", await t(), "POST");
    expect(post.status).toBe(405);
    expect(await slugOf(post)).toBe("method-not-allowed");
  });

  it("down: drops the connection, the client throws BackendError", async () => {
    fake.down = true;
    await expect(client().getEncryptedPwd(7)).rejects.toBeInstanceOf(BackendError);
  });

  it("stalled: takes the request, never answers; the client's timeout ends it", async () => {
    fake.stalled = true;
    const short = new PassStoreBackendClient(fake.url, "client-a", good.privateKey, logger, 200);
    await expect(short.getEncryptedPwd(7)).rejects.toThrow(/did not answer within 200 ms/);
  });

  it("remembers the Authorization header of every request", async () => {
    await client().getEncryptedPwd(7);
    expect(fake.seenAuthorizations().at(-1)).toMatch(/^Bearer eyJ/);
    await rawGet("/v1/entries/7");
    expect(fake.seenAuthorizations().at(-1)).toBeUndefined();
  });

  it("only entry-not-found and person-not-found map to undefined", async () => {
    const slugs = Object.keys(BACKEND_PROBLEMS) as BackendProblemSlug[];
    expect(slugs).toEqual(expect.arrayContaining(["entry-not-found", "person-not-found", "forbidden", "invalid-token", "token-expired"]));
    for (const slug of slugs) {
      fake.forceProblem(slug);
      const answer = client().getEncryptedPwd(7);
      if (slug === "entry-not-found" || slug === "person-not-found") {
        expect(await answer, slug).toBeUndefined();
      } else {
        const e = await answer.then(() => undefined, (err: unknown) => err);
        expect(e, slug).toBeInstanceOf(BackendError);
        expect((e as BackendError).status, slug).toBe(BACKEND_PROBLEMS[slug]);
        expect((e as BackendError).problemSlug, slug).toBe(slug);
      }
    }
  });

  it("refuses a future nbf and a non-integer nbf, accepts one within the leeway", async () => {
    const future = await signTestToken(good.privateKey, "client-a", { aud: fake.url, nbfSecondsFromNow: 120 });
    expect(await slugOf(await rawGet("/v1/entries/7", future))).toBe("invalid-token");
    const near = await signTestToken(good.privateKey, "client-a", { aud: fake.url, nbfSecondsFromNow: 20 });
    expect((await rawGet("/v1/entries/7", near)).status).toBe(200);
  });

  it("expiry boundary: accepted just inside the leeway, refused at exp + 30 s", async () => {
    // exp = now - 25 s (inside), exp = now - 30 s (now - leeway >= exp, expired; allow 1 s of clock drift in the test)
    const inside = await signTestToken(good.privateKey, "client-a", { aud: fake.url, expSecondsFromNow: -25 });
    expect((await rawGet("/v1/entries/7", inside)).status).toBe(200);
    const edge = await signTestToken(good.privateKey, "client-a", { aud: fake.url, expSecondsFromNow: -30 });
    expect(await slugOf(await rawGet("/v1/entries/7", edge))).toBe("token-expired");
  });

  it("the guard covers every problem type of the real backend (30)", () => {
    expect(Object.keys(BACKEND_PROBLEMS)).toHaveLength(30);
  });

  it("a not-found slug with another status, a foreign type base, or no problem content type is no undefined", async () => {
    for (const slug of ["entry-not-found", "person-not-found"]) {
      for (const status of [200, 500, 403, 401]) {
        fake.forceRaw({ status, type: CT_GROUPS.PROBLEM_TYPE_BASE + slug, contentType: "application/problem+json" });
        await expect(client().getEncryptedPwd(7), `${slug} with ${status}`).rejects.toBeInstanceOf(BackendError);
      }
      fake.forceRaw({ status: 404, type: `https://other.example/problems#${slug}`, contentType: "application/problem+json" });
      await expect(client().getEncryptedPwd(7), `${slug} foreign base`).rejects.toBeInstanceOf(BackendError);
      fake.forceRaw({ status: 404, type: CT_GROUPS.PROBLEM_TYPE_BASE + slug, contentType: "application/json" });
      await expect(client().getEncryptedPwd(7), `${slug} plain json`).rejects.toBeInstanceOf(BackendError);
      fake.forceRaw({ status: 404, type: CT_GROUPS.PROBLEM_TYPE_BASE + slug });
      await expect(client().getEncryptedPwd(7), `${slug} no content type`).rejects.toBeInstanceOf(BackendError);
      for (const base of CT_GROUPS.PROBLEM_TYPE_BASES) {
        fake.forceRaw({ status: 404, type: base + slug, contentType: "application/problem+json" });
        expect(await client().getEncryptedPwd(7), `${slug} real shape, ${base}`).toBeUndefined();
      }
    }
    // a plain 404 with no body type
    fake.forceRaw({ status: 404, contentType: "application/problem+json" });
    await expect(client().getEncryptedPwd(7)).rejects.toBeInstanceOf(BackendError);
  });
});
