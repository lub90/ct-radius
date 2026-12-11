import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import pino from "pino";
import { createChurchToolsClient } from "../../src/core/churchtoolsSetup.js";
import { loadGroupsSnapshot } from "../../src/core/modules/ct-groups/loadGroupsSnapshot.js";
import { FakeChurchTools } from "./FakeChurchTools.js";
import { makeTestCa, trustTestCa } from "./testCa.js";

const TOKEN = "fake-token";
let fake: FakeChurchTools;
let restore: () => void;
const auth = { Authorization: `Login ${TOKEN}` };

beforeAll(async () => {
  const ca = makeTestCa();
  restore = trustTestCa(ca.caPem);
  fake = await FakeChurchTools.start({ caServer: ca.serverOptions(["127.0.0.1"]), token: TOKEN, pageSize: 25 });
  for (let i = 1; i <= 75; i++) fake.addPerson({ id: i, username: `user${i}` });
});
afterAll(async () => {
  await fake.stop();
  restore();
});
beforeEach(() => {
  fake.down = false;
  fake.resetCalls();
});

describe("FakeChurchTools", () => {
  it("serves 3 pages of 25 persons with meta.pagination", async () => {
    for (const page of [1, 2, 3]) {
      const res = await fetch(`${fake.url}/api/persons?page=${page}&limit=100`, { headers: auth });
      expect(res.status).toBe(200);
      const body: any = await res.json();
      expect(body.data).toHaveLength(25);
      expect(body.data[0].id).toBe((page - 1) * 25 + 1);
      expect(body.meta.pagination).toEqual({ total: 75, limit: 25, current: page, lastPage: 3 });
    }
  });

  it("refuses a request without the Login header", async () => {
    expect((await fetch(`${fake.url}/api/persons`)).status).toBe(401);
    expect((await fetch(`${fake.url}/api/persons`, { headers: { Authorization: "Login wrong" } })).status).toBe(401);
  });

  it("counts calls per path", async () => {
    await fetch(`${fake.url}/api/persons?page=1`, { headers: auth });
    await fetch(`${fake.url}/api/persons?page=2`, { headers: auth });
    await fetch(`${fake.url}/api/groups/9/members`, { headers: auth });
    expect(fake.calls("/persons")).toBe(2);
    expect(fake.calls("/groups/9/members")).toBe(1);
    expect(fake.calls()).toBe(3);
    fake.resetCalls();
    expect(fake.calls()).toBe(0);
  });

  it("down destroys the connection", async () => {
    fake.down = true;
    await expect(fetch(`${fake.url}/api/persons`, { headers: auth })).rejects.toThrow();
  });

  it("an unknown module key answers 400 validation.integer, as ChurchTools does", async () => {
    const res = await fetch(`${fake.url}/api/custommodules/no-such-key`, { headers: auth });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ message: "validation.integer" });
  });

  it("a deleted group: members 403, the group 404, and loadGroupsSnapshot treats it as empty", async () => {
    fake.addGroup(40, [{ personId: 1, groupMemberStatus: "active" }]);
    fake.addGroup(41, [{ personId: 2, groupMemberStatus: "active" }]);
    fake.deleteGroup(41);
    fake.addModule("ctradius", 5); // the settings read fails the refresh without the module
    expect((await fetch(`${fake.url}/api/groups/41/members`, { headers: auth })).status).toBe(403);
    expect((await fetch(`${fake.url}/api/groups/41`, { headers: auth })).status).toBe(404);
    expect((await fetch(`${fake.url}/api/groups/40`, { headers: auth })).status).toBe(200);
    const client = createChurchToolsClient(fake.url, TOKEN, 5_000);
    const snap = await loadGroupsSnapshot(client, "cmsUserId", [40, 41], pino({ level: "silent" }));
    expect(snap.entries.user1?.groups).toEqual([40]);
    expect(snap.entries.user2).toBeUndefined(); // only in the deleted group: no member of a configured group
  });
});
