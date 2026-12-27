import {
    SYMBOLS,
    getInvalidChars,
    isAllowedString,
    usernameProblem
} from "../../../typescript/src/types/isAllowedString";
import type { LegacySettings } from "../model/schemas";
/** What the guest rules read of the settings (`Settings` and the legacy value both fit). */
export type RuleSettings = LegacySettings;

/** Guest as held by the form (username without prefix, dates as Date). */
export interface GuestFormValue {
    username: string;
    password: string;
    valid: { from: Date; to: Date | null };
    assignedVlan?: number | null;
    comment?: string;
}

/** Guest as written to the KV store. */
export interface GuestRecord {
    username: string;
    password: string;
    assignedVlan?: number;
    valid: { from: string; to: string | null };
    comment: string;
}

const LETTERS_LOWER = "abcdefghijklmnopqrstuvwxyz";
const LETTERS = LETTERS_LOWER + LETTERS_LOWER.toUpperCase();
const DIGITS = "0123456789";

/** `storedVlan`: the VLAN the edited guest already has; it is shown even when the settings offer none. */
export function vlanField(settings: RuleSettings, storedVlan: number | null = null): { visible: boolean; required: boolean } {
    const offered = settings.allowedVlans.length > 0;
    return { visible: offered || storedVlan !== null, required: offered && settings.vlanRequired };
}

/** Pre-filled VLAN of the create form: the default only if it is offered (VLAN 0 counts), else none. */
export function initialVlan(settings: RuleSettings): number | null {
    return settings.allowedVlans.some(v => v.id === settings.defaultVlan) ? settings.defaultVlan : null;
}

/** How the server compares usernames (typescript/src/core/modules/ct-guests/loadGuestsSnapshot.ts `normalize`). */
export function normalizeUsername(name: string): string {
    return name.trim().toLowerCase();
}

/** A stored entry as the server reads it: its raw value, and the guest when it is valid. */
export interface StoredGuestEntry {
    valueId: number;
    guest: { username: string } | null;
    raw: string;
}

/** The username of a stored entry the way the server finds it: the valid guest's, else the raw JSON's if readable. */
export function storedUsername(entry: StoredGuestEntry): string | undefined {
    if (entry.guest) return entry.guest.username;
    try {
        const username: unknown = JSON.parse(entry.raw)?.username;
        return typeof username === "string" ? username : undefined;
    } catch {
        return undefined;
    }
}

/**
 * The stored username that clashes with `username` (other than entry `exceptValueId`), or null. The server ignores
 * every guest whose name is used more than once, expired and faulty entries included, so a clash locks out both.
 */
export function takenUsername(entries: readonly StoredGuestEntry[], username: string, exceptValueId: number | null): string | null {
    const wanted = normalizeUsername(username);
    for (const e of entries) {
        if (e.valueId === exceptValueId) continue;
        const name = storedUsername(e);
        if (name !== undefined && normalizeUsername(name) === wanted) return name;
    }
    return null;
}

/** The value IDs of all entries whose username another entry has too (the server ignores every one of them). */
export function duplicateIds(entries: readonly StoredGuestEntry[]): Set<number> {
    const byName = new Map<string, number[]>();
    for (const e of entries) {
        const name = storedUsername(e);
        if (name === undefined) continue;
        const key = normalizeUsername(name);
        byName.set(key, [...(byName.get(key) ?? []), e.valueId]);
    }
    return new Set([...byName.values()].filter((ids) => ids.length > 1).flat());
}

/** The default end of a new guest: the next calendar day at the same wall-clock time (a DST day has 23 or 25 h). */
export function nextDay(date: Date): Date {
    const d = new Date(date.getTime());
    d.setDate(d.getDate() + 1);
    return d;
}

export function allowedSpecialChars(settings: RuleSettings): string {
    const configured = settings.specialChars ?? SYMBOLS;
    const kept = [...configured].filter(c => SYMBOLS.includes(c)).join("");
    return kept.length > 0 ? kept : SYMBOLS;
}

/** The rule for usernames, shared with the server. */
export { usernameProblem };

/** A message key with its values (keys below `username.`), for a username or a prefix that can't work. */
export function usernameMessage(username: string, names: { space: string; invisible: string }): { key: string; params: Record<string, string> } | null {
    const problem = usernameProblem(username);
    if (problem === null) return null;
    if (problem.kind !== "chars") return { key: `username.${problem.kind}`, params: {} };
    const chars = [...new Set(problem.chars.map((c) => (c === " " ? names.space : c < " " || c === "\x7f" ? names.invisible : c)))].join(" ");
    return { key: "username.chars", params: { chars } };
}

/** The same for the prefix: with a letter after it, as every username goes on after the prefix. */
export const prefixMessage = (prefix: string, names: { space: string; invisible: string }) => usernameMessage(`${prefix.trim()}x`, names);

export function passwordProblems(password: string, settings: RuleSettings): string[] {
    const problems: string[] = [];
    if (password.length < settings.passwordLength) problems.push("too-short");
    if (!/\d/.test(password)) problems.push("no-digit");
    const special = allowedSpecialChars(settings);
    if (![...password].some(c => special.includes(c))) problems.push("no-special");
    if (!isAllowedString(password)) {
        problems.push("invalid-chars:" + getInvalidChars(password).join(""));
    }
    return problems;
}

const pad = (n: number, width = 2) => String(n).padStart(width, "0");

export function toLocalInput(date: Date): string {
    return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
        `T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function fromLocalInput(value: string): Date {
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value);
    if (!m) return new Date(NaN);
    const [y = 0, mo = 1, d = 1, h = 0, mi = 0] = m.slice(1).map(Number);
    return new Date(y, mo - 1, d, h, mi);
}

/** Uniform random integer in [0, n) from crypto, without modulo bias. */
function cryptoRandom(n: number): number {
    const limit = Math.floor(0x100000000 / n) * n;
    const buf = new Uint32Array(1);
    let value: number;
    do {
        crypto.getRandomValues(buf);
        value = buf[0] ?? 0;
    } while (value >= limit);
    return value % n;
}

type Random = (n: number) => number;

export function generateUsername(minLength: number, random: Random = cryptoRandom): string {
    let result = "";
    for (let i = 0; i < minLength; i++) {
        result += LETTERS_LOWER[random(LETTERS_LOWER.length)];
    }
    return result;
}

export function generatePassword(
    minLength: number,
    specialChars: string,
    random: Random = cryptoRandom
): string {
    const chars = [
        DIGITS[random(DIGITS.length)],
        specialChars[random(specialChars.length)]
    ];
    const all = LETTERS + DIGITS + specialChars;
    while (chars.length < minLength) {
        chars.push(all[random(all.length)]);
    }
    // Fisher-Yates shuffle
    for (let i = chars.length - 1; i > 0; i--) {
        const j = random(i + 1);
        [chars[i], chars[j]] = [chars[j], chars[i]];
    }
    return chars.join("");
}

export function toSavedGuest(form: GuestFormValue): GuestRecord {
    const record: GuestRecord = {
        username: form.username,
        password: form.password,
        valid: {
            from: form.valid.from.toISOString(),
            to: form.valid.to === null ? null : form.valid.to.toISOString()
        },
        comment: form.comment ?? ""
    };
    if (form.assignedVlan !== null && form.assignedVlan !== undefined) {
        record.assignedVlan = form.assignedVlan;
    }
    return record;
}
