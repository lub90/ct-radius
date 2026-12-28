import { describe, expect, it } from "vitest";
import { usernameProblem } from "../../src/types/isAllowedString.js";

describe("usernameProblem", () => {
  it.each(["guest-abc", "a", "a.b", ".ab", "gast-jörg", "JÖRG", "o'neil", "a@b.de", "a@b.c.de", "@b.de", "a%b", "a$b", "a/b", "-ab", " trimmed ", "a\u00a0b", "a\u200bb", "a\u0085b"])(
    "%j can log in",
    (name) => expect(usernameProblem(name)).toBeNull()
  );
  it.each([
    ["a b", [" "]],
    ["a\tb\nc", ["\t", "\n"]],
    ["a\u0001b\u007f", ["\u0001", "\u007f"]],
    ["a#30", ["#"]],
    ['a"b', ['"']],
    ["a\\b", ["\\"]],
    ["a b # c", [" ", "#"]]
  ])("%j has characters that don't work", (name, chars) => expect(usernameProblem(name)).toEqual({ kind: "chars", chars }));
  it.each(["a..b", "ab.", "a@b.de."])("%j has a dot in the wrong place", (name) => expect(usernameProblem(name)).toEqual({ kind: "dots" }));
  it.each(["a@b", "a@", "a@.b.de", "a@b@c.de", "a.b@c"])("%j has an @ without a domain", (name) => expect(usernameProblem(name)).toEqual({ kind: "at" }));
});
