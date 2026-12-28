import { describe, expect, it } from "vitest";
import { AppConfigSchema } from "../../src/core/AppConfigSchema.js";

const parse = (extra: object) =>
  AppConfigSchema.safeParse({
    backendConfig: { serverUrl: "https://example.church.tools", apiToken: "token" },
    allowRequestedVlan: false,
    vlanSeparator: "#",
    modules: [],
    ...extra
  });

describe("sessionTimeoutSeconds", () => {
  it("is 4 hours by default", () => expect(parse({}).data!.sessionTimeoutSeconds).toBe(14_400));
  it.each([0, 900, 2_592_000])("accepts %i", (s) => expect(parse({ sessionTimeoutSeconds: s }).data!.sessionTimeoutSeconds).toBe(s));
  it.each([-1, 1, 899, 2_592_001, 1000.5, "3600", null])("refuses %j", (s) => expect(parse({ sessionTimeoutSeconds: s }).success).toBe(false));
});

describe("serverUrl", () => {
  it.each(["http://example.church.tools", "ftp://example.church.tools", "example.church.tools", ""])("refuses %j: https only", (serverUrl) =>
    expect(parse({ backendConfig: { serverUrl, apiToken: "token" } }).success).toBe(false));
});
