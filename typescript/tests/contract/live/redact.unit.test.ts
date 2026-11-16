import { describe, expect, it } from "vitest";
import { redact, redactError } from "./redact.js";

// Invented values only.
const TOKEN = "invented-placeholder-value";
const HOST = "ct.example";
const BACKEND = "https://backend.example/pass";
const NAMES = ["Ada Example", "bob.invented"];
const SECRETS = [TOKEN, HOST, BACKEND, ...NAMES];

describe("redact", () => {
  it("token, host, backend URL and names are replaced", () => {
    const text = [
      `GET https://${HOST}/api/persons with token ${TOKEN}`,
      `backend ${BACKEND}/v1/entries/12 and host CT.EXAMPLE`,
      `fixture users ${NAMES[0]} and ${NAMES[1]}`,
      "Authorization: Login some-other-token-value",
      "authorization: Bearer eyJhbGciOiJFZERTQSJ9.e30.sig"
    ].join("\n");
    const out = redact(text, SECRETS);
    for (const s of [TOKEN, HOST, "CT.EXAMPLE", "backend.example", ...NAMES, "some-other-token-value", "eyJhbGciOiJFZERTQSJ9"]) {
      expect(out).not.toContain(s);
    }
    expect(out).toContain("/v1/entries/12");
    expect(out).toContain("Login <redacted>");
    expect(out).toContain("Bearer <redacted>");
  });

  it("ignores empty and very short secrets instead of shredding the text", () => {
    expect(redact("a status of 401", ["", "a"])).toBe("a status of 401");
  });
});

describe("redactError", () => {
  it("axios-shaped error with Authorization header is redacted", () => {
    const error = Object.assign(new Error("Request failed with status code 401"), {
      name: "AxiosError",
      code: "ERR_BAD_REQUEST",
      config: { method: "get", url: `https://${HOST}/api/persons`, headers: { Authorization: `Login ${TOKEN}` } },
      request: { _header: `GET /api/persons HTTP/1.1\r\nHost: ${HOST}\r\nAuthorization: Login ${TOKEN}\r\n` },
      response: {
        status: 401,
        headers: { "set-cookie": ["ChurchTools_ct=abc"] },
        data: { message: "Session expired!", args: { person: NAMES[0] } }
      }
    });
    const out = redactError(error, SECRETS);
    expect(out).not.toContain(TOKEN);
    expect(out).not.toContain(HOST);
    expect(out).not.toContain(NAMES[0]);
    expect(out).not.toContain("ChurchTools_ct");
    expect(out).toContain("AxiosError");
    expect(out).toContain("401");
    expect(out).toContain("Session expired!");
    expect(out).toContain("GET https://<redacted>/api/persons");
  });

  it("follows the cause of a wrapped error and handles non-errors", () => {
    const inner = { message: `boom at ${HOST}`, response: { status: 403, data: "<html>" }, config: { headers: { Authorization: `Login ${TOKEN}` } } };
    const outer = new Error("Loading the members of group 7 failed: HTTP 403", { cause: inner });
    const out = redactError(outer, SECRETS);
    expect(out).toContain("HTTP 403");
    expect(out).toContain("cause:");
    expect(out).not.toContain(HOST);
    expect(out).not.toContain(TOKEN);
    expect(redactError(`plain ${TOKEN}`, SECRETS)).toBe("plain <redacted>");
  });
});
