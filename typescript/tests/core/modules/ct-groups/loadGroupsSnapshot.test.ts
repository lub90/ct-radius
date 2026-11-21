import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { loadGroupsSnapshot, configuredGroupIds, GUEST_PREFIX_META, CONFIGURED_GROUPS_META, USERNAME_FIELD_META } from "../../../../src/core/modules/ct-groups/loadGroupsSnapshot.js";

const fx = (name: string) =>
  JSON.parse(readFileSync(fileURLToPath(new URL(`./fixtures/churchtools/${name}`, import.meta.url)), "utf8"));

const person = (id: number, name: string) => ({ id, firstName: "X", lastName: "Example", cmsUserId: name });
const member = (personId: number | string, status = "active") => ({ personId, groupMemberStatus: status });

interface Routes {
  persons?: any[];
  members?: Record<number, any[]>;
  settings?: any[] | Error;
  module?: Error;
  categories?: any[];
}

function makeClient(r: Routes) {
  const getAllPages = vi.fn(async (url: string) => {
    if (url === "/persons") return r.persons ?? [];
    const m = /^\/groups\/(\d+)\/members$/.exec(url);
    if (m) return r.members?.[Number(m[1])] ?? [];
    throw new Error("unexpected " + url);
  });
  const get = vi.fn(async (url: string) => {
    if (url === "/custommodules/ctradius") {
      if (r.module) throw r.module;
      return { id: 9 };
    }
    if (url === "/custommodules/9/customdatacategories") {
      return r.categories ?? [{ id: 3, customModuleId: 9, name: "settings" }];
    }
    if (url === "/custommodules/9/customdatacategories/3/customdatavalues") {
      if (r.settings instanceof Error) throw r.settings;
      return r.settings ?? [{ id: 1, value: "{}" }];
    }
    throw new Error("unexpected " + url);
  });
  return { getAllPages, get } as any;
}

const makeLogger = () => ({ warn: vi.fn(), info: vi.fn(), error: vi.fn() }) as any;
const httpError = (status: number) => Object.assign(new Error("HTTP " + status), { response: { status } });

describe("loadGroupsSnapshot", () => {
  it("builds username -> id and active configured groups", async () => {
    const client = makeClient({
      persons: [person(1, "Anna"), person(2, "bob")],
      members: { 71: [member(1)], 194: [member("2")] },
    });
    const res = await loadGroupsSnapshot(client, "cmsUserId", [71, 194], makeLogger());
    expect(res.entries).toEqual({ anna: { id: 1, groups: [71] }, bob: { id: 2, groups: [194] } });
  });

  it("works with the recorded fixtures", async () => {
    const client = makeClient({
      persons: [...fx("persons-page1.json"), ...fx("persons-page2.json")],
      members: { 71: fx("group-members-71.json"), 194: fx("group-members-194.json") },
      settings: fx("ctradius-settings.json"),
    });
    const res = await loadGroupsSnapshot(client, "cmsUserId", [71, 194], makeLogger());
    expect(res.entries).toEqual({
      anna: { id: 1, groups: [71, 194] },
      bob: { id: 2, groups: [194] },
      carla: { id: 3, groups: [] },
    });
    expect(res.meta).toEqual({ [GUEST_PREFIX_META]: "gast-", [CONFIGURED_GROUPS_META]: [71, 194], [USERNAME_FIELD_META]: "cmsUserId" });
  });

  it("waiting members are ignored", async () => {
    const client = makeClient({
      persons: [person(1, "anna")],
      members: { 71: [member(1, "waiting")] },
    });
    const res = await loadGroupsSnapshot(client, "cmsUserId", [71], makeLogger());
    expect(res.entries.anna).toEqual({ id: 1, groups: [] });
  });

  it("sorts groups ascending", async () => {
    const client = makeClient({
      persons: [person(1, "anna")],
      members: { 194: [member(1)], 71: [member(1)] },
    });
    const res = await loadGroupsSnapshot(client, "cmsUserId", [194, 71], makeLogger());
    expect(res.entries.anna.groups).toEqual([71, 194]);
  });

  it("stores the sorted configured group IDs and the username field in meta (item 4)", async () => {
    const client = makeClient({ persons: [person(1, "anna")] });
    const res = await loadGroupsSnapshot(client, "cmsUserId", [194, 5, 71], makeLogger());
    expect(res.meta?.[CONFIGURED_GROUPS_META]).toEqual([5, 71, 194]);
    expect(res.meta?.[USERNAME_FIELD_META]).toBe("cmsUserId");
  });

  it("a deleted group (404) counts as empty and logs an error naming it (item 3)", async () => {
    const logger = makeLogger();
    const client = makeClient({ persons: [person(1, "anna"), person(2, "bob")], members: { 194: [member(2)] } });
    const plain = client.getAllPages.getMockImplementation();
    client.getAllPages.mockImplementation(async (url: string) => {
      if (url === "/groups/71/members") throw httpError(404);
      return plain(url);
    });
    const res = await loadGroupsSnapshot(client, "cmsUserId", [71, 194], logger);
    expect(res.entries).toEqual({ anna: { id: 1, groups: [] }, bob: { id: 2, groups: [194] } });
    expect(logger.error).toHaveBeenCalledWith({ groupId: 71 }, expect.stringContaining("71"));
  });

  it("403 on a group's members fails the refresh, naming the group (item 3)", async () => {
    const client = makeClient({ persons: [person(1, "anna")] });
    client.getAllPages.mockImplementation(async (url: string) => {
      if (url === "/persons") return [person(1, "anna")];
      throw httpError(403);
    });
    await expect(loadGroupsSnapshot(client, "cmsUserId", [71], makeLogger())).rejects.toThrow(/group 71.*403/);
  });

  // Measured on the test instance 2026-11-22: for a non-admin user ChurchTools answers the members of a deleted (or
  // never existing) group with 403 error.forbidden.view, like those of a group it can't see; GET /groups/{id} tells
  // them apart (404 error.notfound for a deleted one, 403 for an invisible one).
  function forbiddenMembers(lookup: Error | object) {
    const client = makeClient({ persons: [person(1, "anna"), person(2, "bob")], members: { 194: [member(2)] } });
    const plain = client.getAllPages.getMockImplementation();
    client.getAllPages.mockImplementation(async (url: string) => {
      if (url === "/groups/71/members") throw httpError(403);
      return plain(url);
    });
    const plainGet = client.get.getMockImplementation();
    client.get.mockImplementation(async (url: string) => {
      if (url === "/groups/71") {
        if (lookup instanceof Error) throw lookup;
        return lookup;
      }
      return plainGet(url);
    });
    return client;
  }

  it("403 on the members of a group ChurchTools no longer knows (lookup 404) counts as deleted", async () => {
    const logger = makeLogger();
    const client = forbiddenMembers(httpError(404));
    const res = await loadGroupsSnapshot(client, "cmsUserId", [71, 194], logger);
    expect(res.entries).toEqual({ anna: { id: 1, groups: [] }, bob: { id: 2, groups: [194] } });
    expect(client.get).toHaveBeenCalledWith("/groups/71");
    expect(logger.error).toHaveBeenCalledWith({ groupId: 71 }, expect.stringContaining("71"));
  });

  it("403 on the members of a group the user can't see (lookup 403) fails the refresh", async () => {
    await expect(loadGroupsSnapshot(forbiddenMembers(httpError(403)), "cmsUserId", [71, 194], makeLogger())).rejects.toThrow(/group 71.*403/);
  });

  it("403 on the members of an existing group (lookup 200) fails the refresh", async () => {
    await expect(loadGroupsSnapshot(forbiddenMembers({ id: 71 }), "cmsUserId", [71, 194], makeLogger())).rejects.toThrow(/group 71.*403/);
  });

  it("a failing lookup after a 403 fails the refresh with the 403", async () => {
    await expect(loadGroupsSnapshot(forbiddenMembers(new Error("socket hang up")), "cmsUserId", [71, 194], makeLogger())).rejects.toThrow(/group 71.*403/);
  });

  it("a members answer that isn't a list fails the refresh, naming the group (item 3)", async () => {
    const client = makeClient({ persons: [person(1, "anna")], members: { 71: { data: [] } as any } });
    await expect(loadGroupsSnapshot(client, "cmsUserId", [71], makeLogger())).rejects.toThrow(/group 71/);
  });

  it("invalid member entry is skipped, the group's other members load", async () => {
    const logger = makeLogger();
    const client = makeClient({ persons: [person(1, "anna"), person(2, "bob")], members: { 71: [member(1), { person: {} }, member(2)] } });
    const res = await loadGroupsSnapshot(client, "cmsUserId", [71], logger);
    expect(res.entries).toEqual({ anna: { id: 1, groups: [71] }, bob: { id: 2, groups: [71] } });
    expect(logger.error).toHaveBeenCalledWith({ groupId: 71, entryIndex: 1 }, expect.stringContaining("71"));
  });

  it("all entries of a group invalid fails the refresh", async () => {
    const client = makeClient({ persons: [person(1, "anna")], members: { 71: [{ person: {} }] } });
    await expect(loadGroupsSnapshot(client, "cmsUserId", [71], makeLogger())).rejects.toThrow(/71/);
  });

  it("duplicate usernames are dropped", async () => {
    const logger = makeLogger();
    const client = makeClient({ persons: [person(1, "Eva"), person(2, "eva "), person(3, "ok")] });
    const res = await loadGroupsSnapshot(client, "cmsUserId", [], logger);
    expect(res.entries.eva).toBeUndefined();
    expect(res.entries.ok).toEqual({ id: 3, groups: [] });
    expect(logger.warn.mock.calls).toContainEqual([{ username: "eva" }, "Username is held by several persons and is ignored"]);
    expect(JSON.stringify(logger.warn.mock.calls)).toContain("eva");
  });

  it("zero persons fails", async () => {
    await expect(loadGroupsSnapshot(makeClient({ persons: [] }), "cmsUserId", [], makeLogger())).rejects.toThrow();
  });

  it("zero usable usernames fails", async () => {
    const client = makeClient({ persons: [{ id: 1 }, { id: 2, cmsUserId: "  " }] });
    await expect(loadGroupsSnapshot(client, "cmsUserId", [], makeLogger())).rejects.toThrow();
  });

  it("no configured groups makes no member calls", async () => {
    const client = makeClient({ persons: [person(1, "anna")] });
    await loadGroupsSnapshot(client, "cmsUserId", [], makeLogger());
    expect(client.getAllPages.mock.calls.map((c: any[]) => c[0])).toEqual(["/persons"]);
  });

  it("reads the guest prefix", async () => {
    const client = makeClient({
      persons: [person(1, "anna")],
      settings: [{ id: 1, value: JSON.stringify({ usernamePrefix: "Gast-" }) }],
    });
    const res = await loadGroupsSnapshot(client, "cmsUserId", [], makeLogger());
    expect(res.meta?.[GUEST_PREFIX_META]).toBe("gast-");
  });

  it("missing guest extension gives empty prefix", async () => {
    const logger = makeLogger();
    const client = makeClient({ persons: [person(1, "anna")], module: httpError(404) });
    const res = await loadGroupsSnapshot(client, "cmsUserId", [], logger);
    expect(res.meta?.[GUEST_PREFIX_META]).toBe("");
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it("missing settings category gives empty prefix", async () => {
    const logger = makeLogger();
    const client = makeClient({ persons: [person(1, "anna")], categories: [] });
    const res = await loadGroupsSnapshot(client, "cmsUserId", [], logger);
    expect(res.meta?.[GUEST_PREFIX_META]).toBe("");
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it("settings category with no value gives empty prefix", async () => {
    const logger = makeLogger();
    const client = makeClient({ persons: [person(1, "anna")], settings: [] });
    const res = await loadGroupsSnapshot(client, "cmsUserId", [], logger);
    expect(res.meta?.[GUEST_PREFIX_META]).toBe("");
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it("settings category with several values gives empty prefix", async () => {
    const logger = makeLogger();
    const client = makeClient({ persons: [person(1, "anna")], settings: [{ id: 1, value: "{}" }, { id: 2, value: "{}" }] });
    const res = await loadGroupsSnapshot(client, "cmsUserId", [], logger);
    expect(res.meta?.[GUEST_PREFIX_META]).toBe("");
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it("persons without a valid id are skipped with a warning", async () => {
    const logger = makeLogger();
    const client = makeClient({ persons: [{ cmsUserId: "noid" }, { id: "x", cmsUserId: "bad" }, person(1, "anna")] });
    const res = await loadGroupsSnapshot(client, "cmsUserId", [], logger);
    expect(Object.keys(res.entries)).toEqual(["anna"]);
    expect(logger.warn.mock.calls.filter(c => c[1] === "Person without a valid id is ignored")).toHaveLength(2);
  });

  it("unparsable or prefix-less settings give empty prefix with a warning", async () => {
    for (const value of ["not json", "{}", JSON.stringify({ usernamePrefix: 5 })]) {
      const logger = makeLogger();
      const client = makeClient({ persons: [person(1, "anna")], settings: [{ id: 1, value }] });
      const res = await loadGroupsSnapshot(client, "cmsUserId", [], logger);
      expect(res.meta?.[GUEST_PREFIX_META]).toBe("");
      expect(logger.warn).toHaveBeenCalledTimes(1);
    }
  });

  it("other settings errors fail the refresh", async () => {
    const client = makeClient({ persons: [person(1, "anna")], settings: httpError(500) });
    await expect(loadGroupsSnapshot(client, "cmsUserId", [], makeLogger())).rejects.toThrow();
  });
});

describe("configuredGroupIds", () => {
  it("deduplicates the three config places", () => {
    const config: any = {
      wifiAccessGroups: [71, 194],
      vlanMapping: {
        assignments: [{ group: 71, vlan: 10 }, { group: 5, vlan: 20 }],
        assignmentsIfRequested: [{ group: 5, vlan: 30 }, { group: 9, vlan: 40 }],
      },
    };
    expect(configuredGroupIds(config).sort((a, b) => a - b)).toEqual([5, 9, 71, 194]);
  });

  it("handles missing vlanMapping", () => {
    expect(configuredGroupIds({ wifiAccessGroups: [3] } as any)).toEqual([3]);
  });
});
