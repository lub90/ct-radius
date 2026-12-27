import { describe, it, expect } from "vitest";
import { ChallengeResponse } from "../../src/types/RadiusResponse";

const LETTERS = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
const DIGITS = "0123456789";
const SYMBOLS = "!@$%&*-_+=?.";
const ALLOWED = LETTERS + DIGITS + SYMBOLS;

// Everything except allowed chars
// Includes whitespace, quotes, control chars, shell chars, FR-unsafe chars, etc.
const ALL_POSSIBLE = Array.from({ length: 127 }, (_, i) => String.fromCharCode(i)).join("");
const FORBIDDEN = ALL_POSSIBLE.split("").filter(ch => !ALLOWED.includes(ch));

describe("ChallengeResponse", () => {
  it("accepts ALL allowed characters individually", () => {
    for (const ch of ALLOWED) {
      expect(() => new ChallengeResponse(`Good${ch}Pass`)).not.toThrow();
    }
  });

  it("throws for ALL forbidden characters individually", () => {
    for (const ch of FORBIDDEN) {
      // Skip unprintable null byte in template literal
      const pwd = ch === "\0" ? "bad" + String.fromCharCode(0) + "pass" : `bad${ch}pass`;

      expect(() => new ChallengeResponse(pwd)).toThrow();
    }
  });

  it("throws for known unsafe examples", () => {
    expect(() => new ChallengeResponse("bad\npass")).toThrow();
    expect(() => new ChallengeResponse("bad#pass")).toThrow();
    expect(() => new ChallengeResponse('bad"pass')).toThrow();
  });

  it("accepts a typical safe password", () => {
    expect(() => new ChallengeResponse("GoodPass123!")).not.toThrow();
  });

  it("accepts a password of 256 characters", () => {
    expect(new ChallengeResponse("a".repeat(256)).toString()).toBe(`Cleartext-Password := "${"a".repeat(256)}"`);
  });

  it("refuses a longer password without naming it", () => {
    expect(() => new ChallengeResponse("a".repeat(257))).toThrow(new Error("Cleartext password is longer than 256 characters"));
  });

  it("the longest answer stays short", () => {
    const vlan = { tunnelType: 13, tunnelMediumType: 6, tunnelPrivateGroupId: Number.MAX_SAFE_INTEGER };
    const r = new ChallengeResponse("a".repeat(256), vlan, new Date("2999-12-31T00:00:00Z")).decidedFor("a".repeat(5000));
    r.limitSession(Number.MAX_SAFE_INTEGER);
    expect(Buffer.byteLength(r.toString())).toBeLessThan(600);
  });

  it("ChallengeResponse with VLAN 0 prints the group id line", () => {
    const out = new ChallengeResponse("Test1234!pass", { tunnelType: 13, tunnelMediumType: 6, tunnelPrivateGroupId: 0 }).toString();
    expect(out).toContain("Ct-Tunnel-Private-Group-Id := 0");
    expect(out).toContain("Ct-Tunnel-Type := 13");
    expect(out).toContain("Ct-Tunnel-Medium-Type := 6");
  });

  describe("session limits", () => {
    const at = (iso: string) => new Date(iso);
    const lines = (r: ChallengeResponse) => r.toString().split("\n").slice(1);

    it("prints none unless told to", () => {
      expect(lines(new ChallengeResponse("GoodPass123!"))).toEqual([]);
    });

    it("prints the session time, and nothing for 0", () => {
      const r = new ChallengeResponse("GoodPass123!");
      r.limitSession(14400);
      expect(lines(r)).toEqual(["Ct-Session-Timeout := 14400"]);
      r.limitSession(0);
      expect(lines(r)).toEqual([]);
    });

    it("prints a guest's end as whole epoch seconds, after the VLAN lines", () => {
      const r = new ChallengeResponse("GoodPass123!", { tunnelType: 13, tunnelMediumType: 6, tunnelPrivateGroupId: 40 }, at("2026-12-25T12:00:00.900Z"));
      r.limitSession(900);
      expect(lines(r).slice(3)).toEqual(["Ct-Session-Timeout := 900", `Ct-Valid-Until := ${Date.UTC(2026, 11, 25, 12) / 1000}`]);
    });

    it("with 0 a guest's end still limits the session, to 30 days at most", () => {
      const r = new ChallengeResponse("GoodPass123!", undefined, at("2026-12-26T00:00:00Z"));
      r.limitSession(0);
      expect(lines(r)).toEqual(["Ct-Session-Timeout := 2592000", `Ct-Valid-Until := ${Date.UTC(2026, 11, 26) / 1000}`]);
    });

    it("caps an end date FreeRADIUS' 32-bit integers can't hold", () => {
      const r = new ChallengeResponse("GoodPass123!", undefined, at("2999-12-31T00:00:00Z"));
      r.limitSession(900);
      expect(lines(r)).toContain("Ct-Valid-Until := 4294967295");
    });
  });
});
