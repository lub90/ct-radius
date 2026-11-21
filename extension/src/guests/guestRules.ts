import {
    SYMBOLS,
    getInvalidChars,
    isAllowedString
} from "../../../typescript/src/types/isAllowedString";
/** Settings the guest rules read (local shape until Task 3 replaces it with the model). */
export interface Settings {
    allowedVlans: { id: number; name: string }[];
    defaultVlan: number;
    vlanRequired: boolean;
    passwordLength: number;
    usernameLength: number;
    usernamePrefix: string;
    guestSSID: string;
    specialChars?: string;
}

/** Guest as held by the form (username without prefix, dates as Date). */
export interface GuestFormValue {
    username: string;
    password: string;
    valid: { from: Date; to: Date };
    assignedVlan?: number | null;
    comment?: string;
}

/** Guest as written to the KV store. */
export interface GuestRecord {
    username: string;
    password: string;
    assignedVlan?: number;
    valid: { from: string; to: string };
    comment: string;
}

const LETTERS_LOWER = "abcdefghijklmnopqrstuvwxyz";
const LETTERS = LETTERS_LOWER + LETTERS_LOWER.toUpperCase();
const DIGITS = "0123456789";

export function vlanField(settings: Settings): { visible: boolean; required: boolean } {
    const visible = settings.allowedVlans.length > 0;
    return { visible, required: visible && settings.vlanRequired };
}

/** Pre-filled VLAN of the create form: the default only if it is offered (VLAN 0 counts), else none. */
export function initialVlan(settings: Settings): number | null {
    return settings.allowedVlans.some(v => v.id === settings.defaultVlan) ? settings.defaultVlan : null;
}

export function allowedSpecialChars(settings: Settings): string {
    const configured = settings.specialChars ?? SYMBOLS;
    const kept = [...configured].filter(c => SYMBOLS.includes(c)).join("");
    return kept.length > 0 ? kept : SYMBOLS;
}

export function passwordProblems(password: string, settings: Settings): string[] {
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
    const [y, mo, d, h, mi] = m.slice(1).map(Number);
    return new Date(y, mo - 1, d, h, mi);
}

/** Uniform random integer in [0, n) from crypto, without modulo bias. */
function cryptoRandom(n: number): number {
    const limit = Math.floor(0x100000000 / n) * n;
    const buf = new Uint32Array(1);
    do {
        crypto.getRandomValues(buf);
    } while (buf[0] >= limit);
    return buf[0] % n;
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
            to: form.valid.to.toISOString()
        },
        comment: form.comment ?? ""
    };
    if (form.assignedVlan !== null && form.assignedVlan !== undefined) {
        record.assignedVlan = form.assignedVlan;
    }
    return record;
}
