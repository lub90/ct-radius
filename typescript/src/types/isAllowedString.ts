export const LETTERS = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
export const DIGITS = "0123456789";
export const SYMBOLS = "!@$%&*-_+=?.";

export const ALLOWED_CHARS = LETTERS + DIGITS + SYMBOLS;

/** The longest password MSCHAPv2 knows (RFC 2759). */
export const MAX_PASSWORD_LENGTH = 256;

/**
 * Returns true if the string contains ONLY allowed characters.
 */
export function isAllowedString(value: string): boolean {
  for (const ch of value) {
    if (!ALLOWED_CHARS.includes(ch)) {
      return false;
    }
  }
  return true;
}


export function getInvalidChars(value: string): string[] {
  const invalid = new Set<string>();

  for (const ch of value) {
    if (!ALLOWED_CHARS.includes(ch)) {
      invalid.add(ch);
    }
  }

  return Array.from(invalid);
}

export function containsUnsafeChars(value: string): boolean {
  return !isAllowedString(value);
}

/** Why a guest with a username can't log in: characters that don't work, or a dot or "@" in the wrong place. */
export type UsernameProblem = { kind: "chars"; chars: string[] } | { kind: "dots" } | { kind: "at" };

/**
 * Why no login can work with this username, or null. FreeRADIUS' `filter_username` rejects a space, "..", a dot at
 * the end and an "@" without a domain before ct-radius runs; it hands `"`, `\` and ASCII control characters over in another
 * spelling; `#` separates a requested VLAN (`vlanSeparator` of the shipped config). `run-eap-tests.sh --real` checks
 * this function against FreeRADIUS. Every other character works, umlauts and even invisible ones included.
 */
export function usernameProblem(username: string): UsernameProblem | null {
  const name = username.trim();
  const chars = [...new Set([...name].filter((c) => ' "\\#'.includes(c) || c < " " || c === "\x7f"))];
  if (chars.length > 0) return { kind: "chars", chars };
  if (name.includes("..") || name.endsWith(".")) return { kind: "dots" };
  if (/@[^@]*@/.test(name) || (name.includes("@") && !/@[^.].*\../.test(name))) return { kind: "at" };
  return null;
}
