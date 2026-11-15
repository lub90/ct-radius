import { describe, it, expect } from "vitest";
import { createChurchToolsClient } from "../../src/core/churchtoolsSetup.js";

function withAdapter(status = 200) {
  const seen: any[] = [];
  const client = createChurchToolsClient("https://ct.example.org", "tok");
  client.ax.defaults.adapter = async (config: any) => {
    seen.push(config);
    const response = { data: { data: [] }, status, statusText: "X", headers: {}, config };
    if (status >= 400) {
      const err: any = new Error("fail");
      err.isAxiosError = true;
      err.response = response;
      err.config = config;
      throw err;
    }
    return response;
  };
  return { client, seen };
}

describe("createChurchToolsClient", () => {
  it("sends Authorization: Login <token> and X-OnlyAuthenticated: 1", async () => {
    const { client, seen } = withAdapter();
    await client.get("/persons/1");
    expect(seen[0].headers.Authorization).toBe("Login tok");
    expect(seen[0].headers["X-OnlyAuthenticated"]).toBe("1");
  });

  it("does not re-login on 401", async () => {
    const { client, seen } = withAdapter(401);
    await expect(client.get("/persons/1")).rejects.toBeDefined();
    expect(seen.some((c) => String(c.url).includes("whoami"))).toBe(false);
    expect(seen).toHaveLength(1);
  });

  it("sets the request timeout when given (item 1b)", () => {
    expect(createChurchToolsClient("https://ct.example.org", "tok", 5000).requestTimeout).toBe(5000);
    expect(createChurchToolsClient("https://ct.example.org", "tok", 30000).requestTimeout).toBe(30000);
  });
});
