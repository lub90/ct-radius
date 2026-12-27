import crypto from "node:crypto";
import type { Cleanup } from "./cleanup.js";

/**
 * The temporary objects of the live contract run on the ChurchTools test instance. Every one is named `TEMP_NAME`
 * (the module, the groups, the guest's username; a settings value made by the run carries it as `createdBy`), so the
 * leftovers of a crashed run can be found and are removed first. The run never touches ct-pass-store's `settings`
 * or `access`.
 */
export const TEMP_NAME = "ct-radius contract test";
export const EXTENSION_KEY = "ctradius";
export const GUEST_CATEGORY = "guests";
export const SETTINGS_CATEGORY = "settings";
/** Group type of the temporary groups (2: a team, as ct-pass-store's contract run uses). */
export const GROUP_TYPE_ID = 2;

export interface Answer {
  status: number;
  /** The parsed body, `undefined` when it isn't JSON. */
  json: unknown;
}

/** An admin's ChurchTools session; `CtSession` on the instance, an in-memory fake in the unit tests. */
export interface AdminApi {
  request(method: string, path: string, options?: { json?: unknown; csrf?: boolean }): Promise<Answer>;
}

/** Thrown when the instance lacks something the run needs; setup turns it into the prerequisite list. */
export class InstancePrerequisiteError extends Error {
  constructor(readonly missing: string[]) {
    super(`The test instance is not ready for the contract run. Missing: ${missing.join("; ")}.`);
    this.name = "InstancePrerequisiteError";
  }
}

type Json = Record<string, unknown>;

export const dataOf = (a: Answer): Json => {
  const data = (a.json as { data?: unknown } | undefined)?.data;
  return data && typeof data === "object" && !Array.isArray(data) ? (data as Json) : {};
};
export const listOf = (a: Answer): Json[] => {
  const data = (a.json as { data?: unknown } | undefined)?.data;
  return Array.isArray(data) ? (data as Json[]) : [];
};

/** Like `admin.request`, but throws (method, path and status only) unless the status is 2xx. */
async function ok(admin: AdminApi, method: string, path: string, options: { json?: unknown; csrf?: boolean } = {}): Promise<Answer> {
  const a = await admin.request(method, path, options);
  if (a.status < 200 || a.status >= 300) throw new Error(`${method} ${path.split("?")[0]} answered ${a.status}`);
  return a;
}

const write = { csrf: true };
const positiveId = (v: unknown): number => {
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n <= 0) throw new Error("ChurchTools answered without a usable id");
  return n;
};

// ---------------------------------------------------------------------------------------------------------------
// Groups

async function staleGroups(admin: AdminApi): Promise<number[]> {
  const a = await ok(admin, "GET", `/groups?query=${encodeURIComponent(TEMP_NAME)}&limit=100`);
  return listOf(a)
    .filter((g) => g.name === TEMP_NAME)
    .map((g) => Number(g.id));
}

/** Deletes a group; one that is already gone counts as deleted. Afterwards it must answer 404. */
export async function deleteGroup(admin: AdminApi, id: number): Promise<void> {
  const d = await admin.request("DELETE", `/groups/${id}`, write);
  if (d.status !== 204 && d.status !== 200 && d.status !== 404) throw new Error(`DELETE /groups/${id} answered ${d.status}`);
  const after = await admin.request("GET", `/groups/${id}`);
  if (after.status !== 404) throw new Error(`group ${id} still answers ${after.status} after DELETE`);
}

/**
 * A group named `TEMP_NAME` with the given members (status per person, the type's default role: without a role not
 * even the members can read the group, measured by ct-pass-store), deleted by `cleanup`.
 */
async function createTempGroup(admin: AdminApi, cleanup: Cleanup, members: [personId: number, status: string][]): Promise<number> {
  const role = listOf(await ok(admin, "GET", "/group/roles")).find((r) => r.groupTypeId === GROUP_TYPE_ID && r.isDefault === true)?.id;
  if (typeof role !== "number") throw new Error(`group type ${GROUP_TYPE_ID} has no default role`);
  const created = await ok(admin, "POST", "/groups", { json: { name: TEMP_NAME, groupTypeId: GROUP_TYPE_ID, groupStatusId: 1, force: true }, ...write });
  const id = positiveId(dataOf(created).id);
  cleanup.add(`temporary group ${id} deleted`, () => deleteGroup(admin, id));
  for (const [personId, groupMemberStatus] of members) {
    await ok(admin, "PUT", `/groups/${id}/members/${personId}`, { json: { groupMemberStatus, groupTypeRoleId: role }, ...write });
  }
  return id;
}

// ---------------------------------------------------------------------------------------------------------------
// The ctradius module

interface Module {
  id: number;
  name: string;
}

async function findModule(admin: AdminApi): Promise<Module | null> {
  const m = listOf(await ok(admin, "GET", "/custommodules")).find((x) => x.shorty === EXTENSION_KEY);
  return m ? { id: positiveId(m.id), name: String(m.name) } : null;
}

const categoriesPath = (moduleId: number) => `/custommodules/${moduleId}/customdatacategories`;
const valuesPath = (moduleId: number, categoryId: number) => `${categoriesPath(moduleId)}/${categoryId}/customdatavalues`;

async function categories(admin: AdminApi, moduleId: number): Promise<{ id: number; name: string }[]> {
  return listOf(await ok(admin, "GET", categoriesPath(moduleId))).map((c) => ({ id: positiveId(c.id), name: String(c.name) }));
}

async function values(admin: AdminApi, moduleId: number, categoryId: number): Promise<{ id: number; value: Json | null }[]> {
  return listOf(await ok(admin, "GET", valuesPath(moduleId, categoryId))).map((v) => {
    let value: Json | null = null;
    try {
      const parsed = JSON.parse(String(v.value));
      if (parsed && typeof parsed === "object") value = parsed as Json;
    } catch {
      // not ours
    }
    return { id: positiveId(v.id), value };
  });
}

async function deleteValue(admin: AdminApi, moduleId: number, categoryId: number, valueId: number): Promise<void> {
  const d = await admin.request("DELETE", `${valuesPath(moduleId, categoryId)}/${valueId}`, write);
  if (d.status !== 204 && d.status !== 200 && d.status !== 404) throw new Error(`DELETE value ${valueId} answered ${d.status}`);
}

/** The module, its categories and their values (the module is named `TEMP_NAME`: only ever one this run made). */
async function deleteModule(admin: AdminApi, moduleId: number): Promise<void> {
  for (const c of await categories(admin, moduleId)) {
    for (const v of await values(admin, moduleId, c.id)) await deleteValue(admin, moduleId, c.id, v.id);
    await ok(admin, "DELETE", `${categoriesPath(moduleId)}/${c.id}`, write);
  }
  const d = await admin.request("DELETE", `/custommodules/${moduleId}`, write);
  if (d.status !== 204 && d.status !== 200 && d.status !== 404) throw new Error(`DELETE module ${moduleId} answered ${d.status}`);
}

const isOurGuest = (v: Json | null) => v?.username === TEMP_NAME;
const isOurSettings = (v: Json | null) => v?.createdBy === TEMP_NAME;

/** Removes what a crashed run left: groups, a module named `TEMP_NAME`, our guest and settings values. */
export async function removeLeftovers(admin: AdminApi): Promise<void> {
  for (const id of await staleGroups(admin)) await deleteGroup(admin, id);
  const mod = await findModule(admin);
  if (!mod) return;
  if (mod.name === TEMP_NAME) {
    await deleteModule(admin, mod.id);
    return;
  }
  for (const c of await categories(admin, mod.id)) {
    const ours = c.name === GUEST_CATEGORY ? isOurGuest : c.name === SETTINGS_CATEGORY ? isOurSettings : null;
    if (!ours) continue;
    for (const v of await values(admin, mod.id, c.id)) if (ours(v.value)) await deleteValue(admin, mod.id, c.id, v.id);
  }
}

/** What this run finds left over after its cleanup (`group 12`, `module 3`, `guest value 7`); empty when clean. */
export async function leftovers(admin: AdminApi): Promise<string[]> {
  const found = (await staleGroups(admin)).map((id) => `group ${id}`);
  const mod = await findModule(admin);
  if (mod?.name === TEMP_NAME) found.push(`module ${mod.id}`);
  else if (mod) {
    for (const c of await categories(admin, mod.id)) {
      const ours = c.name === GUEST_CATEGORY ? isOurGuest : c.name === SETTINGS_CATEGORY ? isOurSettings : null;
      if (!ours) continue;
      for (const v of await values(admin, mod.id, c.id)) if (ours(v.value)) found.push(`${c.name} value ${v.id}`);
    }
  }
  return found;
}

/**
 * The installed extension's module, or one this run creates (named `TEMP_NAME`, with the guest and settings
 * categories, removed by `cleanup`). An installed module without both categories is not completed by the run.
 */
async function ensureModule(admin: AdminApi, cleanup: Cleanup): Promise<{ moduleId: number; created: boolean }> {
  const existing = await findModule(admin);
  if (existing) {
    const names = (await categories(admin, existing.id)).map((c) => c.name);
    const missing = [GUEST_CATEGORY, SETTINGS_CATEGORY].filter((n) => !names.includes(n));
    if (missing.length > 0) {
      throw new InstancePrerequisiteError([`the categories ${missing.join(" and ")} of the installed ct-radius extension (open the extension once, or install it again)`]);
    }
    return { moduleId: existing.id, created: false };
  }
  const a = await admin.request("POST", "/custommodules", { json: { name: TEMP_NAME, shorty: EXTENSION_KEY, description: TEMP_NAME, sortKey: 100 }, ...write });
  if (a.status < 200 || a.status >= 300) {
    throw new InstancePrerequisiteError([`install the ct-radius extension on the instance (creating the ${EXTENSION_KEY} module answered ${a.status})`]);
  }
  const moduleId = positiveId(dataOf(a).id);
  cleanup.add(`temporary module ${moduleId} deleted with its categories and values`, () => deleteModule(admin, moduleId));
  for (const name of [GUEST_CATEGORY, SETTINGS_CATEGORY]) {
    await ok(admin, "POST", categoriesPath(moduleId), { json: { customModuleId: moduleId, name, shorty: name }, ...write });
  }
  return { moduleId, created: true };
}

async function categoryId(admin: AdminApi, moduleId: number, name: string): Promise<number> {
  const c = (await categories(admin, moduleId)).find((x) => x.name === name);
  if (!c) throw new Error(`the ${EXTENSION_KEY} category ${name} is not visible to the admin`);
  return c.id;
}

async function createValue(admin: AdminApi, cleanup: Cleanup, moduleId: number, catId: number, label: string, text: string): Promise<{ id: number; value: string }> {
  const a = await ok(admin, "POST", valuesPath(moduleId, catId), { json: { dataCategoryId: catId, value: text }, ...write });
  const id = positiveId(dataOf(a).id);
  cleanup.add(`${label} ${id} deleted`, () => deleteValue(admin, moduleId, catId, id));
  return { id, value: String(dataOf(a).value) };
}

export interface PreparedInstance {
  groupId: number;
  /** A group this run created and deleted again. */
  deletedGroupId: number;
  guestValueName: string;
  moduleId: number;
  moduleCreated: boolean;
  /** Stores a text in the guest category: a new value (removed by `cleanup`), or over the value `id` stored here before. */
  storeGuestText(text: string, id?: number): Promise<{ id: number; value: string }>;
  /** Only for a value `storeGuestText` made. */
  deleteGuestValue(id: number): Promise<void>;
}

/**
 * Sets up everything the ChurchTools cases need, after removing the leftovers of a crashed run. Registers its undo
 * steps in `cleanup`, the first of them a check that nothing named `TEMP_NAME` is left (it runs last).
 */
export async function prepareInstance(
  admin: AdminApi,
  cleanup: Cleanup,
  people: { activePersonId: number; waitingPersonId: number; servicePersonId?: number }
): Promise<PreparedInstance> {
  cleanup.add("no leftovers on the instance", async () => {
    const left = await leftovers(admin);
    if (left.length > 0) throw new Error(`left on the instance: ${left.join(", ")}`);
  });
  await removeLeftovers(admin);

  const { moduleId, created } = await ensureModule(admin, cleanup);
  const settingsId = await categoryId(admin, moduleId, SETTINGS_CATEGORY);
  if ((await values(admin, moduleId, settingsId)).length === 0) {
    await createValue(admin, cleanup, moduleId, settingsId, "temporary settings value", JSON.stringify({ usernamePrefix: "", createdBy: TEMP_NAME }));
  }
  const guestsId = await categoryId(admin, moduleId, GUEST_CATEGORY);
  const now = Date.now();
  await createValue(admin, cleanup, moduleId, guestsId, "temporary guest value", JSON.stringify({
    username: TEMP_NAME,
    password: crypto.randomBytes(12).toString("hex"),
    valid: { from: new Date(now - 3600_000).toISOString(), to: new Date(now + 86_400_000).toISOString() },
    comment: TEMP_NAME
  }));

  // The service user is a member too: it reads the groups as ct-radius' service user reads its configured groups
  // (measured: without a right on the group it gets 403 "Forbidden to see group", also for a deleted one).
  const sid = people.servicePersonId;
  const service: [number, string][] = sid !== undefined && sid !== people.activePersonId && sid !== people.waitingPersonId ? [[sid, "active"]] : [];
  const groupId = await createTempGroup(admin, cleanup, [
    [people.activePersonId, "active"],
    [people.waitingPersonId, "waiting"],
    ...service
  ]);
  const deletedGroupId = await createTempGroup(admin, cleanup, service);
  await deleteGroup(admin, deletedGroupId);

  const own = new Set<number>();
  const assertOwn = (id: number) => {
    if (!own.has(id)) throw new Error(`guest value ${id} was not made by this run`);
  };
  const storeGuestText = async (text: string, id?: number): Promise<{ id: number; value: string }> => {
    // Only values the clean-up recognizes as this run's
    if (!isOurGuest(JSON.parse(text) as Json)) throw new Error(`a guest of the contract run must be named "${TEMP_NAME}"`);
    if (id === undefined) {
      const created = await createValue(admin, cleanup, moduleId, guestsId, "temporary guest value", text);
      own.add(created.id);
      return created;
    }
    assertOwn(id);
    const a = await ok(admin, "PUT", `${valuesPath(moduleId, guestsId)}/${id}`, { json: { dataCategoryId: guestsId, value: text }, ...write });
    return { id: positiveId(dataOf(a).id), value: String(dataOf(a).value) };
  };
  const deleteGuestValue = async (id: number) => {
    assertOwn(id);
    await deleteValue(admin, moduleId, guestsId, id);
  };
  return { groupId, deletedGroupId, guestValueName: TEMP_NAME, moduleId, moduleCreated: created, storeGuestText, deleteGuestValue };
}

// ---------------------------------------------------------------------------------------------------------------
// The admin's session on the instance

/**
 * An admin's ChurchTools session by login token (`Authorization: Login <token>`), with a cookie jar and a CSRF token
 * for writes as ct-utils keeps them under a login token.
 * Talks only to the test instance; redirects are never followed; errors carry method, path and status only.
 */
export class CtSession implements AdminApi {
  private cookies = new Map<string, string>();
  private csrf: string | null = null;
  private readonly realFetch: typeof fetch;

  constructor(
    private readonly root: string,
    private readonly token: string,
    realFetch: typeof fetch = globalThis.fetch
  ) {
    this.realFetch = realFetch;
  }

  async request(method: string, path: string, options: { json?: unknown; csrf?: boolean } = {}): Promise<Answer> {
    const url = `${this.root}/api${path}`;
    if (new URL(url).origin !== this.root) throw new Error("CtSession only talks to the test instance");
    const headers: Record<string, string> = { Accept: "application/json", Authorization: `Login ${this.token}` };
    if (this.cookies.size > 0) headers.Cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    if (options.csrf) headers["CSRF-Token"] = await this.csrfToken();
    let body: string | undefined;
    if (options.json !== undefined) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(options.json);
    }
    const response = await this.realFetch(url, { method, headers, ...(body !== undefined ? { body } : {}), redirect: "manual" });
    for (const line of response.headers.getSetCookie()) {
      const pair = line.split(";", 1)[0]!;
      const eq = pair.indexOf("=");
      if (eq > 0) this.cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }
    const text = await response.text();
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    return { status: response.status, json };
  }

  /** `GET /whoami`: the id of the person the token belongs to. */
  async whoamiId(): Promise<number> {
    const a = await this.request("GET", "/whoami");
    const id = (dataOf(a) as { id?: unknown }).id;
    if (a.status !== 200 || typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0) throw new Error(`GET /whoami answered ${a.status} without a person id`);
    return id;
  }

  private async csrfToken(): Promise<string> {
    if (this.csrf === null) {
      const a = await this.request("GET", "/csrftoken");
      const data = (a.json as { data?: unknown } | undefined)?.data;
      if (typeof data !== "string") throw new Error(`GET /csrftoken answered ${a.status} without a token`);
      this.csrf = data;
    }
    return this.csrf;
  }
}
