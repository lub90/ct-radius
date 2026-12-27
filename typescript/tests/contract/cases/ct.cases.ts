import { strict as assert } from "node:assert";
import { createCtApi } from "ct-utils";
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
      if (!("error" in outcome)) return assert.deepEqual(outcome.members, []);
      const status = statusOf(outcome.error);
      if (status === 404) return;
      // A non-admin gets 403 on a deleted group's members (measured 2026-11-22); loadGroupsSnapshot then asks for
      // the group itself and treats only its 404 as deleted.
      assert.equal(status, 403, "a deleted group's members answer 404, 403 or an empty list");
      const lookup = await client.get(`/groups/${deletedGroupId}`).then(
        () => ({ status: 200 }),
        (error: unknown) => ({ status: statusOf(error) })
      );
      assert.equal(lookup.status, 404, "after a 403 on the members, GET /groups/{id} of the deleted group answers 404");
    }
  },
  {
    name: "unknown module key answers 400",
    async run({ client }) {
      // ct-utils' moduleId (and so both loaders) relies on it: an unknown key is null, not a 404
      const error = await rejection(client.get("/custommodules/ct-radius-contract-no-such-module"));
      assert.equal(statusOf(error), 400);
      assert.equal(await createCtApi(client, "ct-radius-contract-no-such-module").moduleId("ct-radius-contract-no-such-module"), null);
    }
  },
  {
    name: "the extension module, its guest category and the guest value are read as the guests loader reads them (value is a JSON string)",
    async run({ client, extensionKey, guestCategoryShorty, guestValueName }) {
      const module: any = await client.get(`/custommodules/${extensionKey}`);
      assert.ok(Number.isInteger(module.id), "module has an integer id");
      const categories: any[] = await client.get(`/custommodules/${module.id}/customdatacategories`);
      assert.ok(Array.isArray(categories));
      const category = categories.find((c) => c.name === guestCategoryShorty);
      assert.ok(category, "guest category is listed");
      assert.ok(Number.isInteger(category.id));
      assert.equal(category.customModuleId, module.id);

      const api = createCtApi(client, extensionKey);
      assert.equal(await api.moduleId(extensionKey), module.id);
      const listed = (await api.categories(module.id)).find((c) => c.name === guestCategoryShorty);
      assert.equal(listed?.id, category.id, "ct-utils lists the guest category by name");
      const values = await api.values(module.id, category.id);
      assert.ok(Array.isArray(values));
      const usernames = values.map((v) => {
        assert.equal(typeof v.value, "string", "value is a JSON string");
        return JSON.parse(v.value).username;
      });
      assert.ok(usernames.includes(guestValueName), "the guest is among the values");
    }
  },
  {
    name: "a stored guest text comes back with the same content, new and changed",
    async run({ client, extensionKey, guestCategoryShorty, guestValueName, storeGuestText, deleteGuestValue }) {
      const api = createCtApi(client, extensionKey);
      const moduleId = await api.moduleId(extensionKey);
      assert.ok(moduleId !== null);
      const category = (await api.categories(moduleId)).find((c) => c.name === guestCategoryShorty);
      assert.ok(category, "guest category is listed");
      // as the extension's saveGuest compares: whitespace and escapes may differ, content and key order may not
      const content = (value: string) => JSON.stringify(JSON.parse(value));
      const stored = async (id: number) => {
        const value = (await api.values(moduleId, category.id)).find((v) => v.id === id);
        assert.ok(value, "the value is listed");
        return content(value.value);
      };
      // What a manager may type into the comment: markup, quotes, line breaks, umlauts, emoji, spaces at the ends
      const text = (comment: string) =>
        JSON.stringify({
          username: guestValueName,
          password: "Contract!@$%&*-_+=?.1",
          valid: { from: "2020-01-01T00:00:00.000Z", to: "2020-01-02T00:00:00.000Z" },
          assignedVlan: 0,
          comment
        });
      const first = text(' <b>Zoë & "Jürgen"</b> \\ / \'x\' 100 % 😀\r\n\tline 2  ');
      const changed = text("&amp; &lt;i&gt; \\u00e4 \\n + ß € ");
      // saveGuest compares the list with the answer to its own write, so both must have the content
      const { id, value } = await storeGuestText(first);
      try {
        assert.equal(content(value), first, "the answer to the new value");
        assert.equal(await stored(id), first, "the new value in the list");
        const answer = await storeGuestText(changed, id);
        assert.equal(answer.id, id, "a change keeps the value's ID");
        assert.equal(content(answer.value), changed, "the answer to the change");
        assert.equal(await stored(id), changed, "the changed value in the list");
      } finally {
        await deleteGuestValue(id);
      }
      assert.ok(!(await api.values(moduleId, category.id)).some((v) => v.id === id), "the deleted value is gone");
    }
  }
];
