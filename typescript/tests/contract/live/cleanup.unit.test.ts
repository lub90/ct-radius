import { describe, expect, it } from "vitest";
import { Cleanup } from "./cleanup.js";
import { prepareInstance, TEMP_NAME, type AdminApi, type Answer } from "./instance.js";

describe("Cleanup", () => {
  it("every step runs even if an earlier one throws", async () => {
    const cleanup = new Cleanup();
    const ran: string[] = [];
    cleanup.add("first", async () => void ran.push("first"));
    cleanup.add("second", async () => {
      ran.push("second");
      throw new Error("second broke");
    });
    cleanup.add("third", async () => void ran.push("third"));
    const failures = await cleanup.run();
    // last in, first out
    expect(ran).toEqual(["third", "second", "first"]);
    expect(failures).toEqual(["second: Error: second broke"]);
    expect(cleanup.done).toEqual(["third", "first"]);
    // a second run has nothing left to do
    expect(await cleanup.run()).toEqual([]);
  });

  it("redacts a failure message with the secrets it was given", async () => {
    const cleanup = new Cleanup(() => ["tok3n-invented"]);
    cleanup.add("step", async () => {
      throw new Error("refused tok3n-invented");
    });
    expect(await cleanup.run()).toEqual(["step: Error: refused <redacted>"]);
  });
});

/** An in-memory ChurchTools admin session: groups, roles and one custom module tree, with a call log. */
class FakeAdmin implements AdminApi {
  readonly log: string[] = [];
  private nextId = 100;
  groups = new Map<number, { name: string; members: Map<number, string> }>();
  modules: { id: number; name: string; shorty: string }[] = [];
  categories: { id: number; customModuleId: number; name: string; shorty: string }[] = [];
  values: { id: number; dataCategoryId: number; value: string }[] = [];

  async request(method: string, path: string, options: { json?: unknown } = {}): Promise<Answer> {
    this.log.push(`${method} ${path}`);
    const body = (options.json ?? {}) as Record<string, any>;
    const url = new URL(path, "https://ct.example");
    const p = url.pathname;
    let m: RegExpMatchArray | null;
    const ok = (data: unknown, status = 200): Answer => ({ status, json: { data } });
    const notFound: Answer = { status: 404, json: { message: "not found" } };

    if (method === "GET" && p === "/groups") {
      const q = url.searchParams.get("query") ?? "";
      return ok([...this.groups].filter(([, g]) => g.name.includes(q)).map(([id, g]) => ({ id, name: g.name })));
    }
    if (method === "GET" && p === "/group/roles") return ok([{ id: 9, groupTypeId: 2, isDefault: true }, { id: 8, groupTypeId: 2, isDefault: false }]);
    if (method === "POST" && p === "/groups") {
      const id = this.nextId++;
      this.groups.set(id, { name: body.name, members: new Map() });
      return ok({ id }, 201);
    }
    if ((m = p.match(/^\/groups\/(\d+)$/))) {
      const id = Number(m[1]);
      if (!this.groups.has(id)) return notFound;
      if (method === "DELETE") {
        this.groups.delete(id);
        return { status: 204, json: undefined };
      }
      return ok({ id });
    }
    if (method === "PUT" && (m = p.match(/^\/groups\/(\d+)\/members\/(\d+)$/))) {
      const g = this.groups.get(Number(m[1]));
      if (!g) return notFound;
      g.members.set(Number(m[2]), body.groupMemberStatus);
      return ok({});
    }
    if (p === "/custommodules") {
      if (method === "GET") return ok(this.modules);
      const mod = { id: this.nextId++, name: body.name, shorty: body.shorty };
      this.modules.push(mod);
      return ok(mod, 201);
    }
    if ((m = p.match(/^\/custommodules\/(\d+)$/)) && method === "DELETE") {
      const id = Number(m[1]);
      if (!this.modules.some((x) => x.id === id)) return notFound;
      this.modules = this.modules.filter((x) => x.id !== id);
      return { status: 204, json: undefined };
    }
    if ((m = p.match(/^\/custommodules\/(\d+)\/customdatacategories$/))) {
      const moduleId = Number(m[1]);
      if (method === "GET") return ok(this.categories.filter((c) => c.customModuleId === moduleId));
      const c = { id: this.nextId++, customModuleId: moduleId, name: body.name, shorty: body.shorty };
      this.categories.push(c);
      return ok(c, 201);
    }
    if ((m = p.match(/^\/custommodules\/\d+\/customdatacategories\/(\d+)$/)) && method === "DELETE") {
      this.categories = this.categories.filter((c) => c.id !== Number(m![1]));
      return { status: 204, json: undefined };
    }
    if ((m = p.match(/^\/custommodules\/\d+\/customdatacategories\/(\d+)\/customdatavalues$/))) {
      const categoryId = Number(m[1]);
      if (method === "GET") return ok(this.values.filter((v) => v.dataCategoryId === categoryId));
      const v = { id: this.nextId++, dataCategoryId: categoryId, value: body.value };
      this.values.push(v);
      return ok(v, 201);
    }
    if ((m = p.match(/^\/custommodules\/\d+\/customdatacategories\/\d+\/customdatavalues\/(\d+)$/)) && (method === "DELETE" || method === "PUT")) {
      const id = Number(m[1]);
      const stored = this.values.find((v) => v.id === id);
      if (!stored) return notFound;
      if (method === "PUT") {
        stored.value = body.value;
        return ok(stored);
      }
      this.values = this.values.filter((v) => v.id !== id);
      return { status: 204, json: undefined };
    }
    throw new Error(`FakeAdmin: unexpected ${method} ${path}`);
  }
}

describe("prepareInstance", () => {
  it("leftovers are removed before creating", async () => {
    const admin = new FakeAdmin();
    // A crashed run left a group, and a guest in the installed extension's guest category.
    admin.groups.set(7, { name: TEMP_NAME, members: new Map() });
    admin.groups.set(8, { name: "Choir", members: new Map() });
    admin.modules.push({ id: 1, name: "ct-radius", shorty: "ctradius" });
    admin.categories.push({ id: 2, customModuleId: 1, name: "guests", shorty: "guests" }, { id: 3, customModuleId: 1, name: "settings", shorty: "settings" });
    admin.values.push(
      { id: 4, dataCategoryId: 2, value: JSON.stringify({ username: TEMP_NAME }) },
      { id: 5, dataCategoryId: 2, value: JSON.stringify({ username: "real-guest" }) },
      { id: 6, dataCategoryId: 3, value: JSON.stringify({ usernamePrefix: "guest-" }) }
    );

    const cleanup = new Cleanup();
    const prepared = await prepareInstance(admin, cleanup, { activePersonId: 21, waitingPersonId: 22 });

    const firstCreate = admin.log.findIndex((l) => l.startsWith("POST "));
    expect(admin.log.indexOf("DELETE /groups/7")).toBeGreaterThan(-1);
    expect(admin.log.indexOf("DELETE /groups/7")).toBeLessThan(firstCreate);
    const staleGuest = admin.log.findIndex((l) => l.endsWith("/customdatavalues/4") && l.startsWith("DELETE"));
    expect(staleGuest).toBeGreaterThan(-1);
    expect(staleGuest).toBeLessThan(firstCreate);

    // What the cases get: a live group with an active and a waiting member, a deleted group, the guest.
    expect(prepared.moduleCreated).toBe(false);
    expect(admin.groups.get(prepared.groupId)?.members).toEqual(new Map([[21, "active"], [22, "waiting"]]));
    expect(admin.groups.has(prepared.deletedGroupId)).toBe(false);
    expect(admin.values.filter((v) => JSON.parse(v.value).username === TEMP_NAME)).toHaveLength(1);

    expect(await cleanup.run()).toEqual([]);
    // Only what this run created is gone; the real guest, settings, module and the other group stay.
    expect([...admin.groups.keys()]).toEqual([8]);
    expect(admin.values.map((v) => v.id)).toEqual([5, 6]);
    expect(admin.modules).toHaveLength(1);
  });

  it("creates the module when it is missing and removes all of it afterwards; a module left by a crash goes first", async () => {
    const admin = new FakeAdmin();
    admin.modules.push({ id: 1, name: TEMP_NAME, shorty: "ctradius" });
    admin.categories.push({ id: 2, customModuleId: 1, name: "guests", shorty: "guests" });
    const cleanup = new Cleanup();
    const prepared = await prepareInstance(admin, cleanup, { activePersonId: 21, waitingPersonId: 22 });
    expect(admin.log.indexOf("DELETE /custommodules/1")).toBeLessThan(admin.log.findIndex((l) => l.startsWith("POST ")));
    expect(prepared.moduleCreated).toBe(true);
    expect(admin.modules.map((m) => m.name)).toEqual([TEMP_NAME]);
    expect(admin.categories.map((c) => c.name).sort()).toEqual(["guests", "settings"]);
    expect(await cleanup.run()).toEqual([]);
    expect(admin.modules).toEqual([]);
    expect(admin.groups.size).toBe(0);
  });

  describe("guest texts of a case, in an installed module", () => {
    const text = (comment: string) => JSON.stringify({ username: TEMP_NAME, comment });
    async function installed() {
      const admin = new FakeAdmin();
      admin.modules.push({ id: 1, name: "ct-radius", shorty: "ctradius" });
      admin.categories.push({ id: 2, customModuleId: 1, name: "guests", shorty: "guests" }, { id: 3, customModuleId: 1, name: "settings", shorty: "settings" });
      admin.values.push(
        { id: 5, dataCategoryId: 2, value: JSON.stringify({ username: "real-guest" }) },
        { id: 6, dataCategoryId: 3, value: JSON.stringify({ usernamePrefix: "guest-" }) }
      );
      const cleanup = new Cleanup();
      const prepared = await prepareInstance(admin, cleanup, { activePersonId: 21, waitingPersonId: 22 });
      return { admin, cleanup, prepared };
    }

    it("are stored and changed, and removed by the cleanup when the case did not", async () => {
      const { admin, cleanup, prepared } = await installed();
      const { id, value } = await prepared.storeGuestText(text("a"));
      expect(value).toBe(text("a"));
      expect(await prepared.storeGuestText(text("b"), id)).toEqual({ id, value: text("b") });
      expect(admin.values.find((v) => v.id === id)?.value).toBe(text("b"));
      expect(await cleanup.run()).toEqual([]);
      expect(admin.values.map((v) => v.id)).toEqual([5, 6]);
    });

    it("can be deleted by the case; the cleanup copes with it", async () => {
      const { admin, cleanup, prepared } = await installed();
      const { id } = await prepared.storeGuestText(text("a"));
      await prepared.deleteGuestValue(id);
      expect(admin.values.some((v) => v.id === id)).toBe(false);
      expect(await cleanup.run()).toEqual([]);
    });

    it("another name and values the run did not make are refused", async () => {
      const { admin, prepared } = await installed();
      await expect(prepared.storeGuestText(JSON.stringify({ username: "real-guest" }))).rejects.toThrow(/must be named/);
      await expect(prepared.storeGuestText(text("a"), 5)).rejects.toThrow(/not made by this run/);
      await expect(prepared.deleteGuestValue(5)).rejects.toThrow(/not made by this run/);
      expect(admin.values.find((v) => v.id === 5)?.value).toBe(JSON.stringify({ username: "real-guest" }));
    });
  });

  it("a leftover found after cleanup is a failure", async () => {
    const admin = new FakeAdmin();
    admin.modules.push({ id: 1, name: "ct-radius", shorty: "ctradius" });
    admin.categories.push({ id: 2, customModuleId: 1, name: "guests", shorty: "guests" }, { id: 3, customModuleId: 1, name: "settings", shorty: "settings" });
    admin.values.push({ id: 6, dataCategoryId: 3, value: JSON.stringify({ usernamePrefix: "" }) });
    const cleanup = new Cleanup();
    await prepareInstance(admin, cleanup, { activePersonId: 21, waitingPersonId: 22 });
    // Something outside the cleanup creates another temporary group during the run.
    admin.groups.set(99, { name: TEMP_NAME, members: new Map() });
    const failures = await cleanup.run();
    expect(failures).toEqual([expect.stringMatching(/no leftovers.*group 99/)]);
  });
});
