import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { getInvalidChars, isAllowedString } from "../../src/types/isAllowedString";
import { passwordProblems } from "../../../extension/src/guests/guestRules";

// Parity guard: the password policy cases are copied from ct-pass-store (see SOURCES.json). ct-radius and
// ct-pass-store must agree on which characters a password may contain, or member WiFi logins fail.

interface PolicyCase {
  name: string;
  password: string;
  minLength: number;
  violations: string[];
}

const cases: PolicyCase[] = JSON.parse(
  fs.readFileSync(path.join(__dirname, "password-policy-cases.json"), "utf8"),
);

const isAscii = (s: string) => [...s].every(c => c.charCodeAt(0) < 128);

// Five cases are "too-long" by byte count and carry only that violation although they hold non-ASCII characters.
// ct-radius refuses non-ASCII before it looks at the length, so for these only isAllowedString is compared (it must
// refuse them); the violation list cannot be compared one to one.
const nonAsciiTooLong = cases.filter(c => c.violations.includes("too-long") && !isAscii(c.password));

describe("password policy parity with ct-pass-store", () => {
  it("copy has the expected shape and the five non-ASCII too-long cases", () => {
    expect(cases.length).toBeGreaterThan(0);
    expect(nonAsciiTooLong).toHaveLength(5);
  });

  it.each(cases.map(c => [c.name, c] as const))("character set: %s", (_name, c) => {
    const policyRefusesChars = c.violations.includes("invalid-character");
    if (nonAsciiTooLong.includes(c)) {
      expect(isAllowedString(c.password)).toBe(false);
      expect(getInvalidChars(c.password).length).toBeGreaterThan(0);
      return;
    }
    expect(isAllowedString(c.password)).toBe(!policyRefusesChars);
    expect(getInvalidChars(c.password).length > 0).toBe(policyRefusesChars);
  });

  it.each(cases.map(c => [c.name, c] as const))("extension passwordProblems: %s", (_name, c) => {
    const problems = passwordProblems(c.password, { passwordLength: c.minLength } as any);
    const hasInvalid = problems.some(p => p.startsWith("invalid-chars:"));
    if (nonAsciiTooLong.includes(c)) {
      expect(hasInvalid).toBe(true);
      return;
    }
    expect(hasInvalid).toBe(c.violations.includes("invalid-character"));
    // Same slugs for the rules both sides have. Length is in bytes for ct-pass-store, so only ASCII is compared;
    // a too-long case lists only that violation (the length check stops the others), so it is skipped here.
    if (isAscii(c.password) && !c.violations.includes("too-long")) {
      expect(problems.includes("too-short")).toBe(c.violations.includes("too-short"));
      expect(problems.includes("no-digit")).toBe(c.violations.includes("missing-digit"));
      expect(problems.includes("no-special")).toBe(c.violations.includes("missing-symbol"));
    }
  });
});
