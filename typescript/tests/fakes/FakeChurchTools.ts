import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:https";
import type { AddressInfo } from "node:net";

export interface FakePerson {
  id: number;
  username: string;
  firstName?: string;
  lastName?: string;
}
export interface FakeMember {
  personId: number;
  groupMemberStatus: string;
}
export interface FakeCategory {
  id: number;
  shorty: string;
  name: string;
}
export interface FakeValue {
  id: number;
  value: string;
}

/** The person field that carries the username in this fake (the real instance's field is configurable). */
export const DEFAULT_USERNAME_FIELD = "cmsUserId";
/** ChurchTools' own default page size; the library's getAllPages asks for 100 per page. */
const DEFAULT_PAGE_SIZE = 100;

/**
 * A https stand-in for the ChurchTools REST API under `/api`, with the shapes ct-radius' loaders read:
 * paged `{ data, meta.pagination }` lists for persons and group members, extension modules with categories and values
 * (an unknown module key answers `400 validation.integer`).
 * Every request needs `Authorization: Login <token>`, otherwise the answer is a 401 like ChurchTools gives.
 */
export class FakeChurchTools {
  down = false;
  readonly url: string;

  private readonly persons: FakePerson[] = [];
  private readonly groups = new Map<number, FakeMember[]>();
  private readonly modules = new Map<string, number>();
  private readonly categories = new Map<number, FakeCategory[]>();
  private readonly values = new Map<string, FakeValue[]>();
  private readonly callCounts = new Map<string, number>();
  private readonly forced = new Map<string, number | "stall">();
  private readonly authorizations: Array<string | undefined> = [];

  private constructor(
    private readonly server: Server,
    private readonly token: string,
    private readonly pageSize: number,
    private readonly usernameField: string,
    port: number
  ) {
    this.url = `https://127.0.0.1:${port}`;
  }

  static async start(opts: {
    caServer: { key: string; cert: string };
    token: string;
    pageSize?: number;
    usernameField?: string;
  }): Promise<FakeChurchTools> {
    let fake: FakeChurchTools | undefined;
    const server = createServer(opts.caServer, (req, res) => fake!.handle(req, res));
    server.on("secureConnection", (socket) => {
      if (fake?.down) socket.destroy();
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const port = (server.address() as AddressInfo).port;
    fake = new FakeChurchTools(server, opts.token, opts.pageSize ?? DEFAULT_PAGE_SIZE, opts.usernameField ?? DEFAULT_USERNAME_FIELD, port);
    return fake;
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => {
      this.server.close(() => resolve());
      this.server.closeAllConnections();
    });
  }

  /** Requests seen so far (also refused ones), for one path below `/api` such as `/persons`, or all of them. */
  calls(path?: string): number {
    if (path === undefined) return [...this.callCounts.values()].reduce((a, b) => a + b, 0);
    return this.callCounts.get(path) ?? 0;
  }

  /** Requests seen so far per path below `/api` (also refused ones). */
  callsByPath(): Record<string, number> {
    return Object.fromEntries(this.callCounts);
  }

  /** Test control: answer every request for this path below `/api` with this status (also with a valid token). */
  forceStatus(path: string, status: number): void {
    this.forced.set(path, status);
  }

  /** Test control: never answer requests for this path (the connection stays open until the client gives up). */
  stall(path: string): void {
    this.forced.set(path, "stall");
  }

  /** `Authorization` header values of the requests seen so far, in order (undefined when a request sent none). */
  seenAuthorizations(): Array<string | undefined> {
    return [...this.authorizations];
  }

  resetCalls(): void {
    this.callCounts.clear();
  }

  addPerson(p: FakePerson): void {
    this.persons.push(p);
  }

  addGroup(id: number, members: FakeMember[]): void {
    this.groups.set(id, members);
  }

  deleteGroup(id: number): void {
    this.groups.delete(id);
  }

  addModule(key: string, id: number): void {
    this.modules.set(key, id);
  }

  addCategory(moduleId: number, c: FakeCategory): void {
    const list = this.categories.get(moduleId) ?? [];
    list.push(c);
    this.categories.set(moduleId, list);
  }

  setValues(moduleId: number, categoryId: number, values: FakeValue[]): void {
    this.values.set(`${moduleId}/${categoryId}`, values);
  }

  private handle(req: IncomingMessage, res: ServerResponse): void {
    const url = new URL(req.url ?? "/", this.url);
    const path = url.pathname.startsWith("/api/") ? url.pathname.slice("/api".length) : url.pathname;
    this.callCounts.set(path, (this.callCounts.get(path) ?? 0) + 1);

    this.authorizations.push(req.headers.authorization);

    if (this.down) {
      req.socket.destroy();
      return;
    }
    const force = this.forced.get(path);
    if (force === "stall") return;
    if (force !== undefined) {
      this.send(res, force, { message: `Forced ${force}`, errorId: "fake-forced" });
      return;
    }
    if (req.headers.authorization !== `Login ${this.token}`) {
      this.send(res, 401, { message: "Session expired!", translatedMessage: "Session expired!", errorId: "fake-401" });
      return;
    }
    if (req.method !== "GET") {
      this.send(res, 405, { message: "Method not allowed" });
      return;
    }

    let m: RegExpMatchArray | null;
    if (path === "/persons") {
      const list = this.persons.map((p) => ({
        id: p.id,
        firstName: p.firstName ?? "Test",
        lastName: p.lastName ?? "Person",
        [this.usernameField]: p.username
      }));
      this.sendPage(res, url, list);
    } else if ((m = path.match(/^\/groups\/(\d+)$/))) {
      const id = Number(m[1]);
      if (this.groups.has(id)) this.send(res, 200, { data: { id } });
      else this.send(res, 404, { message: "Not found", messageKey: "error.notfound", errorId: "fake-404" });
    } else if ((m = path.match(/^\/groups\/(\d+)\/members$/))) {
      const members = this.groups.get(Number(m[1]));
      // as ChurchTools answers a non-admin for a deleted or unknown group (measured 2026-11-22)
      if (!members) this.send(res, 403, { message: "Forbidden", messageKey: "error.forbidden.view", errorId: "fake-403" });
      else {
        this.sendPage(
          res,
          url,
          members.map((x) => ({
            personId: x.personId,
            groupMemberStatus: x.groupMemberStatus,
            person: { domainType: "person", domainIdentifier: String(x.personId) }
          }))
        );
      }
    } else if ((m = path.match(/^\/custommodules\/([^/]+)$/))) {
      const id = this.resolveModule(m[1]!);
      // ChurchTools reads an unknown key as a numeric ID and answers 400 (shape as in ct-utils v0.1.0's fake)
      if (id === undefined && !/^\d+$/.test(m[1]!)) this.send(res, 400, { message: "validation.integer" });
      else if (id === undefined) this.send(res, 404, { message: "Module not found" });
      else this.send(res, 200, { data: { id, shorty: [...this.modules].find(([, v]) => v === id)![0], name: "Fake extension" } });
    } else if ((m = path.match(/^\/custommodules\/(\d+)\/customdatacategories$/))) {
      const moduleId = Number(m[1]);
      const list = this.categories.get(moduleId) ?? [];
      this.send(res, 200, { data: list.map((c) => ({ ...c, customModuleId: moduleId })) });
    } else if ((m = path.match(/^\/custommodules\/(\d+)\/customdatacategories\/(\d+)\/customdatavalues$/))) {
      const moduleId = Number(m[1]);
      const categoryId = Number(m[2]);
      if (!this.categories.get(moduleId)?.some((c) => c.id === categoryId)) {
        this.send(res, 404, { message: "Category not found" });
      } else {
        const list = this.values.get(`${moduleId}/${categoryId}`) ?? [];
        this.send(res, 200, { data: list.map((v) => ({ id: v.id, dataCategoryId: categoryId, customModuleId: moduleId, value: v.value })) });
      }
    } else {
      this.send(res, 404, { message: "Not found" });
    }
  }

  private resolveModule(keyOrId: string): number | undefined {
    const byKey = this.modules.get(keyOrId);
    if (byKey !== undefined) return byKey;
    const id = Number(keyOrId);
    return [...this.modules.values()].includes(id) ? id : undefined;
  }

  /** ChurchTools' paging: `page` (1-based) and `limit` (capped at this fake's page size), answered with `meta.pagination`. */
  private sendPage(res: ServerResponse, url: URL, all: unknown[]): void {
    const requested = Number(url.searchParams.get("limit"));
    const limit = Number.isInteger(requested) && requested > 0 ? Math.min(requested, this.pageSize) : this.pageSize;
    const pageParam = Number(url.searchParams.get("page"));
    const current = Number.isInteger(pageParam) && pageParam > 0 ? pageParam : 1;
    const lastPage = Math.max(1, Math.ceil(all.length / limit));
    this.send(res, 200, {
      data: all.slice((current - 1) * limit, current * limit),
      meta: { count: Math.min(limit, Math.max(0, all.length - (current - 1) * limit)), pagination: { total: all.length, limit, current, lastPage } }
    });
  }

  private send(res: ServerResponse, status: number, body: unknown): void {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  }
}
