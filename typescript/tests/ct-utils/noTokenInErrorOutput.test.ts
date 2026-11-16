import { inspect } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ExtensionData } from "../../src/ct-utils/lib/ExtensionData.js";
import { Permissions } from "../../src/ct-utils/lib/Permissions.js";

const TOKEN = "token-that-must-not-be-printed";

/** Shaped like the AxiosError the ChurchTools client throws: the request config carries the token. */
const axiosError = () =>
  Object.assign(new Error("socket hang up"), {
    code: "ECONNRESET",
    config: { headers: { Authorization: `Login ${TOKEN}` } },
    request: { _header: `GET /api/x\r\nAuthorization: Login ${TOKEN}\r\n` }
  });

/** A client whose module and category lookups work, unless `failing` names the request that throws. */
function client(failing: string) {
  const answer = (key: string, value: unknown) => (key === failing ? Promise.reject(axiosError()) : Promise.resolve(value));
  return {
    get: (path: string) => {
      if (path === "/custommodules/ctradius") return answer("module", { id: 1 });
      if (path === "/custommodules/1/customdatacategories") return answer("categories", [{ id: 2, name: "guests" }]);
      if (path === "/permissions/global") return answer("permissions", {});
      return answer("values", []);
    },
    post: () => answer("post", { id: 3 }),
    put: () => answer("put", { id: 3 }),
    deleteApi: () => answer("delete", undefined)
  };
}

let printed: string;
beforeEach(() => {
  printed = "";
  for (const level of ["error", "warn", "log", "info"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      printed += args.map((a) => (typeof a === "string" ? a : inspect(a, { depth: 10 }))).join(" ") + "\n";
    });
  }
});
afterEach(() => vi.restoreAllMocks());

const cases: [string, string, (c: any) => Promise<unknown>][] = [
  ["resolving the module", "module", (c) => new ExtensionData(c, "ctradius").getCategoryData("guests")],
  ["fetching the categories", "categories", (c) => new ExtensionData(c, "ctradius").getCategoryData("guests")],
  ["creating a category", "post", (c) => new ExtensionData(c, "ctradius").createCategory("New", "new", "{}")],
  ["checking category data", "values", (c) => new ExtensionData(c, "ctradius").categoryHasData("guests")],
  ["deleting an entry", "delete", (c) => new ExtensionData(c, "ctradius").deleteCategoryEntry("guests", 5)],
  ["creating an entry", "post", (c) => new ExtensionData(c, "ctradius").createCategoryEntry("guests", {})],
  ["updating an entry", "put", (c) => new ExtensionData(c, "ctradius").updateCategoryEntry("guests", 5, {})],
  ["fetching global permissions", "permissions", (c) => new Permissions(c, "ctradius").fetchGlobalPermissions()]
];

describe("ct-utils print no request headers of a failed ChurchTools request", () => {
  it.each(cases)("%s: the error is rethrown, the token is not printed", async (_name, failing, run) => {
    await expect(run(client(failing))).rejects.toThrow("socket hang up");
    expect(printed).toContain("socket hang up");
    expect(printed).not.toContain(TOKEN);
  });
});
