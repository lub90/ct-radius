import { describe, expect, it } from "vitest";
import { CtSession } from "./instance.js";

// Invented values only.
function recordingFetch(answers: Record<string, unknown>) {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const fake = (async (url: string, init: RequestInit) => {
    calls.push({ url, headers: init.headers as Record<string, string> });
    const path = new URL(url).pathname.replace(/^\/api/, "");
    return new Response(JSON.stringify(answers[path] ?? { data: {} }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as unknown as typeof fetch;
  return { calls, fake };
}

describe("CtSession", () => {
  it("sends the login token and no /login", async () => {
    const { calls, fake } = recordingFetch({ "/whoami": { data: { id: 11 } }, "/csrftoken": { data: "invented-csrf" } });
    const s = new CtSession("https://ct.example", "t0k", fake);
    await s.request("GET", "/whoami");
    await s.request("DELETE", "/groups/5", { csrf: true });
    expect(calls.length).toBeGreaterThan(0);
    for (const c of calls) expect(c.headers.Authorization).toBe("Login t0k");
    expect(calls.some((c) => new URL(c.url).pathname === "/api/login")).toBe(false);
  });

  it("whoamiId gives the person id and refuses anything else", async () => {
    expect(await new CtSession("https://ct.example", "t0k", recordingFetch({ "/whoami": { data: { id: 11 } } }).fake).whoamiId()).toBe(11);
    for (const id of [0, "11", undefined]) {
      await expect(new CtSession("https://ct.example", "t0k", recordingFetch({ "/whoami": { data: { id } } }).fake).whoamiId()).rejects.toThrow(/whoami/);
    }
  });
});
