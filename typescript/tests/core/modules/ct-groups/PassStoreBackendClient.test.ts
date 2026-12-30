import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import crypto from "crypto";
import { jwtVerify } from "jose";
import {
  PassStoreBackendClient,
  BackendError,
} from "../../../../src/core/modules/ct-groups/PassStoreBackendClient";
import { CT_GROUPS } from "../../../../src/core/modules/ct-groups/constants";

const BASE = CT_GROUPS.PROBLEM_TYPE_BASE;
const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
const URL_ = "https://pass.example.org";

const problem = (slug: string, status: number, title: string) =>
  new Response(JSON.stringify({ type: BASE + slug, title, status, detail: `detail of ${slug}` }), {
    status,
    headers: { "Content-Type": "application/problem+json" },
  });
const ok = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });

let fetchMock: ReturnType<typeof vi.fn>;
let logger: { info: ReturnType<typeof vi.fn>; warn: ReturnType<typeof vi.fn>; error: ReturnType<typeof vi.fn>; debug: ReturnType<typeof vi.fn> };

const make = (url = URL_) => new PassStoreBackendClient(url, "ct-radius", privateKey, logger as any);

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
});
afterEach(() => vi.unstubAllGlobals());

describe("PassStoreBackendClient", () => {
  it("requests /v1/entries/{id} with a bearer token for the configured backend", async () => {
    fetchMock.mockResolvedValue(ok({ secondaryPwd: "abc" }));
    await expect(make().getEncryptedPwd(56)).resolves.toBe("abc");
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe("https://pass.example.org/v1/entries/56");
    const auth = init.headers.Authorization as string;
    expect(auth).toMatch(/^Bearer /);
    const { payload } = await jwtVerify(auth.slice(7), publicKey);
    expect(payload.aud).toBe("https://pass.example.org");
    expect(init.headers.Accept).toBe("application/json");
    expect(init.signal).toBeDefined();
  });

  it("trailing slash normalized", async () => {
    fetchMock.mockResolvedValue(ok({ secondaryPwd: "abc" }));
    await make("https://pass.example.org//").getEncryptedPwd(1);
    expect(String(fetchMock.mock.calls[0][0])).toBe("https://pass.example.org/v1/entries/1");
  });

  it("entry-not-found -> undefined", async () => {
    fetchMock.mockResolvedValue(problem("entry-not-found", 404, "No password entry"));
    await expect(make().getEncryptedPwd(1)).resolves.toBeUndefined();
    expect(logger.info).toHaveBeenCalledTimes(1);
  });

  it("person-not-found -> undefined", async () => {
    fetchMock.mockResolvedValue(problem("person-not-found", 404, "Person not found"));
    await expect(make().getEncryptedPwd(1)).resolves.toBeUndefined();
  });

  // Literal addresses: backends in use send the old one, so neither may disappear unnoticed.
  it.each([
    ["the repository's address", "https://github.com/wirsindcgks/ct-pass-store/blob/main/backend/docs/problems.md#"],
    ["the address before the move", "https://github.com/lub90/ct-pass-store/blob/main/backend/docs/problems.md#"],
  ])("reads problem types with %s", async (_name, base) => {
    const answer = (slug: string, status: number) =>
      new Response(JSON.stringify({ type: base + slug, title: "t", status }), {
        status,
        headers: { "Content-Type": "application/problem+json" },
      });
    fetchMock.mockResolvedValueOnce(answer("entry-not-found", 404));
    await expect(make().getEncryptedPwd(1)).resolves.toBeUndefined();
    fetchMock.mockResolvedValueOnce(answer("person-not-found", 404));
    await expect(make().getEncryptedPwd(1)).resolves.toBeUndefined();
    fetchMock.mockResolvedValueOnce(answer("invalid-token", 401));
    await expect(make().getEncryptedPwd(1)).rejects.toMatchObject({ status: 401, problemSlug: "invalid-token" });
  });

  it.each([
    ["the same path under another owner", "https://github.com/someone-else/ct-pass-store/blob/main/backend/docs/problems.md#entry-not-found"],
    ["a known address in the middle", `https://evil.example/?x=${BASE}entry-not-found`],
  ])("%s is an unexpected problem type", async (_name, type) => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ type, title: "t", status: 404 }), {
        status: 404,
        headers: { "Content-Type": "application/problem+json" },
      })
    );
    await expect(make().getEncryptedPwd(1)).rejects.toMatchObject({
      message: expect.stringContaining("unexpected problem type"),
      problemSlug: undefined,
    });
  });

  it("not-found route is an error", async () => {
    fetchMock.mockResolvedValue(problem("not-found", 404, "Not found"));
    const err = await make().getEncryptedPwd(1).catch((e) => e);
    expect(err).toBeInstanceOf(BackendError);
    for (const s of ["404", "not-found", "Not found", "detail of not-found"]) expect(err.message).toContain(s);
  });

  it("foreign type with a matching slug is an error", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ type: "https://evil.example/problems#entry-not-found", status: 404 }), {
        status: 404,
        headers: { "Content-Type": "application/problem+json" },
      }),
    );
    const err = await make().getEncryptedPwd(1).catch((e) => e);
    expect(err).toBeInstanceOf(BackendError);
    expect(err.message).toContain("https://evil.example/problems#entry-not-found");
  });

  it("404 without problem body is an error", async () => {
    fetchMock.mockResolvedValue(new Response("<html>", { status: 404 }));
    await expect(make().getEncryptedPwd(1)).rejects.toBeInstanceOf(BackendError);
  });

  it("200 with HTML body is an error", async () => {
    fetchMock.mockResolvedValue(
      new Response("<html>login</html>", { status: 200, headers: { "Content-Type": "text/html" } }),
    );
    await expect(make().getEncryptedPwd(1)).rejects.toBeInstanceOf(BackendError);
  });

  it("200 without secondaryPwd is an error", async () => {
    fetchMock.mockResolvedValueOnce(ok({}));
    await expect(make().getEncryptedPwd(1)).rejects.toBeInstanceOf(BackendError);
    fetchMock.mockResolvedValueOnce(ok({ secondaryPwd: "" }));
    await expect(make().getEncryptedPwd(1)).rejects.toBeInstanceOf(BackendError);
  });

  it.each([
    ["invalid-token", 401],
    ["token-expired", 401],
    ["forbidden", 403],
    ["misconfigured", 500],
    ["upstream-unavailable", 502],
    ["upstream-rate-limited", 503],
    ["internal-error", 500],
  ])("%s is an error", async (slug, status) => {
    fetchMock.mockResolvedValue(problem(slug, status, "Some title"));
    const err = await make().getEncryptedPwd(1).catch((e) => e);
    expect(err).toBeInstanceOf(BackendError);
    expect(err.problemSlug).toBe(slug);
    expect(err.status).toBe(status);
  });

  it("network error", async () => {
    fetchMock.mockRejectedValue(new TypeError("fetch failed"));
    const err = await make().getEncryptedPwd(1).catch((e) => e);
    expect(err).toBeInstanceOf(BackendError);
    expect(err.message).toContain(URL_);
  });

  it("network error includes the cause code and message", async () => {
    const e = new TypeError("fetch failed", {
      cause: Object.assign(new Error("certificate has expired"), { code: "CERT_HAS_EXPIRED" }),
    });
    fetchMock.mockRejectedValue(e);
    const err = await make().getEncryptedPwd(1).catch((x) => x);
    expect(err).toBeInstanceOf(BackendError);
    expect(err.message).toContain("CERT_HAS_EXPIRED");
    expect(err.message).toContain("certificate has expired");
  });

  it("does not follow redirects; a redirect rejection is a BackendError", async () => {
    fetchMock.mockRejectedValue(new TypeError("fetch failed", { cause: new Error("unexpected redirect") }));
    const err = await make().getEncryptedPwd(1).catch((x) => x);
    expect(fetchMock.mock.calls[0][1].redirect).toBe("error");
    expect(err).toBeInstanceOf(BackendError);
    expect(err.message).toContain("unexpected redirect");
  });

  it("timeout while reading the body is reported as a timeout", async () => {
    const res = ok({ secondaryPwd: "abc" });
    vi.spyOn(res, "json").mockRejectedValue(new DOMException("timed out", "TimeoutError"));
    fetchMock.mockResolvedValue(res);
    const err = await make().getEncryptedPwd(1).catch((x) => x);
    expect(err).toBeInstanceOf(BackendError);
    expect(err.message).toContain("3000");
    expect(err.message).not.toContain("invalid JSON");
  });

  it("timeout while reading a problem body is reported as a timeout", async () => {
    const res = problem("internal-error", 500, "x");
    vi.spyOn(res, "json").mockRejectedValue(new DOMException("timed out", "TimeoutError"));
    fetchMock.mockResolvedValue(res);
    const err = await make().getEncryptedPwd(1).catch((x) => x);
    expect(err.message).toContain("3000");
  });

  it("timeout", async () => {
    fetchMock.mockRejectedValue(new DOMException("timed out", "TimeoutError"));
    const err = await make().getEncryptedPwd(1).catch((e) => e);
    expect(err).toBeInstanceOf(BackendError);
    expect(err.message).toContain("3000");
  });

  it("error message has no token", async () => {
    fetchMock.mockResolvedValue(problem("invalid-token", 401, "Invalid token"));
    const err = await make().getEncryptedPwd(1).catch((e) => e);
    const auth = fetchMock.mock.calls[0][1].headers.Authorization as string;
    expect(err.message).not.toContain(auth);
    expect(err.message).not.toContain(auth.slice(7));
  });

  it.each([0, -1, 1.5, NaN])("invalid personId %s", async (id) => {
    await expect(make().getEncryptedPwd(id)).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
