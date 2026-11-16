import { strict as assert } from "node:assert";
import { ExtensionData } from "../../../src/ct-utils/lib/ExtensionData.js";
import type { ContractCase, CtTarget } from "./types.js";

const statusOf = (error: any): number | undefined => error?.response?.status ?? error?.status;

async function rejection(promise: Promise<unknown>): Promise<any> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new assert.AssertionError({ message: "expected the request to be refused, but it succeeded" });
}

/** Asserts only what ct-radius' loaders rely on, so the same cases run against the fake and a real instance. */
export const ctCases: ContractCase<CtTarget>[] = [
  {
    name: "login token is accepted",
    async run({ client }) {
      const persons = await client.get("/persons", { limit: 1 });
      assert.ok(Array.isArray(persons), "persons answer is a list");
    }
  },
  {
    name: "bad login token is refused the way createChurchToolsClient callers handle",
    async run({ badTokenClient }) {
      const error = await rejection(badTokenClient.get("/persons", { limit: 1 }));
      assert.equal(statusOf(error), 401);
    }
  },
  {
    name: 'getAllPages("/persons") returns meta.pagination.total persons',
    async run({ client }) {
      const all: any[] = await client.getAllPages("/persons");
      const first: any = await client.get("/persons", { limit: 100, page: 1 }, true);
      const pagination = first?.data?.meta?.pagination;
      const { total, current, limit, lastPage } = pagination ?? {};
      assert.ok(Number.isInteger(total), "meta.pagination.total is an integer");
      assert.ok(total > 0, "there are persons");
      assert.equal(current, 1);
      assert.ok(Number.isInteger(limit) && limit > 0, "meta.pagination.limit is a positive integer");
      assert.ok(Number.isInteger(lastPage), "meta.pagination.lastPage is an integer");
      assert.equal(lastPage, Math.max(1, Math.ceil(total / limit)));
      assert.equal(all.length, total);
    }
  },
  {
    name: "persons carry a numeric id and a string username field",
    async run({ client, usernameFieldName }) {
      const all: any[] = await client.getAllPages("/persons");
      assert.ok(all.every((p) => Number.isInteger(p.id)), "every person has an integer id");
      assert.ok(
        all.some((p) => typeof p[usernameFieldName] === "string" && p[usernameFieldName].trim() !== ""),
        `some person has a string ${usernameFieldName}`
      );
    }
  },
  {
    name: "group members carry personId and groupMemberStatus, including a waiting member",
    async run({ client, group }) {
      const members: any[] = await client.getAllPages(`/groups/${group.id}/members`);
      for (const m of members) {
        assert.ok(Number.isInteger(m.personId), "personId is an integer");
        assert.equal(typeof m.groupMemberStatus, "string");
      }
      const active = members.find((m) => m.personId === group.activePersonId);
      assert.equal(active?.groupMemberStatus, "active");
      const waiting = members.find((m) => m.personId === group.waitingPersonId);
      assert.ok(waiting, "the waiting member is listed");
      assert.notEqual(waiting.groupMemberStatus, "active");
    }
  },
  {
    name: "a deleted group answers what loadGroupsSnapshot treats as empty",
    async run({ client, deletedGroupId }) {
      const outcome = await client.getAllPages(`/groups/${deletedGroupId}/members`).then(
        (members: unknown) => ({ members }),
        (error: unknown) => ({ error })
      );
      if ("error" in outcome) assert.equal(statusOf(outcome.error), 404);
      else assert.deepEqual(outcome.members, []);
    }
  },
  {
    name: "the extension module, its guest category and the guest value are read as ExtensionData reads them (value is a JSON string)",
    async run({ client, extensionKey, guestCategoryShorty, guestValueName }) {
      const module: any = await client.get(`/custommodules/${extensionKey}`);
      assert.ok(Number.isInteger(module.id), "module has an integer id");
      const categories: any[] = await client.get(`/custommodules/${module.id}/customdatacategories`);
      assert.ok(Array.isArray(categories));
      const category = categories.find((c) => c.name === guestCategoryShorty);
      assert.ok(category, "guest category is listed");
      assert.ok(Number.isInteger(category.id));
      assert.equal(category.customModuleId, module.id);

      const values: any[] = await new ExtensionData(client, extensionKey).getCategoryData(guestCategoryShorty);
      assert.ok(Array.isArray(values));
      const usernames = values.map((v) => {
        assert.equal(typeof v.value, "string", "value is a JSON string");
        return JSON.parse(v.value).username;
      });
      assert.ok(usernames.includes(guestValueName), "the guest is among the values");
    }
  },
  {
    name: "the ctradius settings category is readable",
    async run({ client, extensionKey }) {
      const entry = await new ExtensionData(client, extensionKey).getCategoryData("settings", true);
      assert.equal(typeof entry.value, "string", "settings value is a JSON string");
      assert.equal(typeof JSON.parse(entry.value).usernamePrefix, "string", "settings carry a string usernamePrefix");
    }
  }
];
