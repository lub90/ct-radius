import { afterAll, beforeAll, describe, it } from "vitest";
import { createChurchToolsClient } from "../../src/core/churchtoolsSetup.js";
import { FakeChurchTools } from "../fakes/FakeChurchTools.js";
import { makeTestCa, trustTestCa } from "../fakes/testCa.js";
import crypto from "node:crypto";
import { FakeBackend, signTestToken } from "../fakes/FakeBackend.js";
import { backendCases } from "./cases/backend.cases.js";
import { ctCases } from "./cases/ct.cases.js";
import type { BackendTarget, CtTarget } from "./cases/types.js";

const TOKEN = "fake-token";
let fake: FakeChurchTools;
let restore: () => void;
let target: CtTarget;

beforeAll(async () => {
  const ca = makeTestCa();
  restore = trustTestCa(ca.caPem);
  fake = await FakeChurchTools.start({ caServer: ca.serverOptions(["127.0.0.1"]), token: TOKEN, pageSize: 25 });
  for (let i = 1; i <= 75; i++) fake.addPerson({ id: i, username: `user${i}` });
  fake.addGroup(10, [
    { personId: 1, groupMemberStatus: "active" },
    { personId: 2, groupMemberStatus: "waiting" }
  ]);
  fake.addModule("ctradius", 5);
  fake.addCategory(5, { id: 50, shorty: "guests", name: "guests" });
  fake.addCategory(5, { id: 51, shorty: "settings", name: "settings" });
  const guests = new Map([[500, JSON.stringify({ username: "guest1" })]]);
  const publish = () => fake.setValues(5, 50, [...guests].map(([id, value]) => ({ id, value })));
  publish();
  fake.setValues(5, 51, [{ id: 510, value: JSON.stringify({ usernamePrefix: "guest-" }) }]);
  target = {
    client: createChurchToolsClient(fake.url, TOKEN),
    badTokenClient: createChurchToolsClient(fake.url, "wrong-token"),
    group: { id: 10, activePersonId: 1, waitingPersonId: 2 },
    deletedGroupId: 11,
    extensionKey: "ctradius",
    guestCategoryShorty: "guests",
    guestValueName: "guest1",
    // The fake has no writes: this only checks the case itself; whether ChurchTools keeps the text shows the live run
    async storeGuestText(text, id = 501) {
      guests.set(id, text);
      publish();
      return { id, value: text };
    },
    async deleteGuestValue(id) {
      guests.delete(id);
      publish();
    },
    usernameFieldName: "cmsUserId"
  };
});
afterAll(async () => {
  await fake.stop();
  restore();
});

describe("ChurchTools contract cases against the fake", () => {
  for (const c of ctCases) it(c.name, () => c.run(target));
});

describe("Backend contract cases against the fake", () => {
  let backend: FakeBackend;
  let restoreBackend: () => void;
  let backendTarget: BackendTarget;

  beforeAll(async () => {
    const ca = makeTestCa();
    restoreBackend = trustTestCa(ca.caPem);
    backend = await FakeBackend.start({ caServer: ca.serverOptions(["127.0.0.1"]), audience: "placeholder" });
    backend.audience = backend.url;
    const key = crypto.generateKeyPairSync("ed25519");
    const noPermission = crypto.generateKeyPairSync("ed25519");
    backend.addMachineClient({ id: "radius", publicKey: key.publicKey, permissions: ["entries:read"] });
    backend.addMachineClient({ id: "reader-less", publicKey: noPermission.publicKey, permissions: [] });
    backend.setEntry(1, "c2VjcmV0LWNpcGhlcnRleHQ=");
    backend.knownPerson(2);
    backendTarget = {
      backendUrl: backend.url,
      clientId: "radius",
      key: key.privateKey,
      unknownKey: crypto.generateKeyPairSync("ed25519").privateKey,
      noPermissionClientId: "reader-less",
      noPermissionKey: noPermission.privateKey,
      personWithEntry: 1,
      personWithoutEntry: 2,
      unknownPersonId: 3,
      signRaw: (claims) =>
        signTestToken(key.privateKey, "radius", {
          aud: claims.aud ?? backend.url,
          ...(claims.expSecondsFromNow !== undefined ? { expSecondsFromNow: claims.expSecondsFromNow } : {})
        })
    };
  });
  afterAll(async () => {
    await backend.stop();
    restoreBackend();
  });

  for (const c of backendCases) it(c.name, () => c.run(backendTarget));
});
