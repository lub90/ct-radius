import crypto from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { machineClientEntries, refusalReason, routedFetch, sandboxEnv } from "./sandbox.js";

// Invented values only; nothing here starts PHP or touches the network.
const DOCUMENTED = [
  "CPS_SANDBOX_CACHE_DIR",
  "CPS_SANDBOX_CT_API_URL",
  "CPS_SANDBOX_CT_API_TOKEN",
  "CPS_SANDBOX_CORS_ORIGIN",
  "CPS_SANDBOX_OAUTH_CLIENT_ID",
  "CPS_SANDBOX_OAUTH_CLIENT_SECRET",
  "CPS_SANDBOX_JWT_SECRET",
  "CPS_SANDBOX_SETTINGS",
  "CPS_SANDBOX_SETTINGS_CATEGORY_ID",
  "CPS_SANDBOX_ADMIN_GROUP_ID",
  "CPS_SANDBOX_MACHINE_CLIENTS"
];

describe("sandbox environment", () => {
  const key = crypto.generateKeyPairSync("ed25519").privateKey;
  const opts = {
    sandboxDir: "/nowhere",
    apiUrl: "https://ct.example/api",
    apiToken: "invented-token",
    machineClients: [
      { id: "reader-one", key, permissions: ["entries:read"] },
      { id: "reader-none", key: crypto.generateKeyPairSync("ed25519").privateKey, permissions: [] }
    ],
    settings: { categoryId: 4, requirePasswordForPasswordChange: false }
  };

  it("holds only PATH, the worker count and documented variables, none inherited from this process", () => {
    process.env.CT_API_TOKEN_PROBE = "must-not-pass";
    const env = sandboxEnv(opts, "/tmp/x/cache", "s".repeat(64));
    delete process.env.CT_API_TOKEN_PROBE;
    for (const name of Object.keys(env)) expect(["PATH", "PHP_CLI_SERVER_WORKERS", ...DOCUMENTED]).toContain(name);
    expect(env).not.toHaveProperty("CPS_SANDBOX_SETUP_MODE");
    expect(env).not.toHaveProperty("CPS_SANDBOX_CONFIG_DIR");
    expect(JSON.stringify(env)).not.toContain("must-not-pass");
    expect(JSON.parse(env.CPS_SANDBOX_SETTINGS!)).toEqual({ requirePasswordForPasswordChange: false });
    expect(env.CPS_SANDBOX_SETTINGS_CATEGORY_ID).toBe("4");
  });

  it("lists the machine clients in the access format, public keys only", () => {
    const entries = machineClientEntries(opts.machineClients, new Date("2026-11-16T12:00:00Z"));
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({ id: "reader-one", createdAt: "2026-11-16", permissions: ["entries:read"] });
    expect(entries[1]).toMatchObject({ id: "reader-none", permissions: [] });
    const publicKey = (entries[0]!.publicKeys as string[])[0]!;
    expect(publicKey).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const raw = key.export({ format: "jwk" });
    expect(JSON.stringify(entries)).not.toContain(String(raw.d));
  });

  it("the refusal reason leaves out the server's request log", () => {
    const stderr = [
      "[Mon Nov 16 21:00:00 2026] PHP 8.3.6 Development Server (http://127.0.0.1:4000) started",
      "[Mon Nov 16 21:00:00 2026] 127.0.0.1:51000 Accepted",
      "[866785] [Mon Nov 16 21:00:00 2026] Failed to poll event",
      "[866782] [Mon Nov 16 21:00:00 2026] CPS_SANDBOX_MACHINE_CLIENTS must be a JSON list.",
      "[Mon Nov 16 21:00:00 2026] 127.0.0.1:51000 [500]: GET /v1/no-such-route"
    ].join("\n");
    expect(refusalReason(stderr)).toBe("CPS_SANDBOX_MACHINE_CLIENTS must be a JSON list.");
    expect(refusalReason("")).toBe("no reason on stderr");
  });
});

describe("routedFetch", () => {
  it("sends requests below the backend URL to the sandbox, refuses the rest of its origin, passes others on", async () => {
    const real = vi.fn(async () => new Response("ok"));
    const f = routedFetch("https://backend.example/pass/", "http://127.0.0.1:4000", real as unknown as typeof fetch);
    const init = { headers: { Authorization: "Bearer x" }, redirect: "error" as const };
    await f("https://backend.example/pass/v1/entries/3", init);
    expect(real).toHaveBeenLastCalledWith("http://127.0.0.1:4000/v1/entries/3", init);
    await expect(f("https://backend.example/other/v1/entries/3")).rejects.toThrow(/refused/);
    await expect(f("https://backend.example/pass")).rejects.toThrow(/refused/);
    expect(real).toHaveBeenCalledTimes(1);
    await f("https://ct.example/api/persons");
    expect(real).toHaveBeenLastCalledWith("https://ct.example/api/persons", undefined);
  });
});
