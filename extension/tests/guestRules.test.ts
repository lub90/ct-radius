import { describe, expect, it } from "vitest";
import {
    duplicateIds,
    allowedSpecialChars,
    fromLocalInput,
    generatePassword,
    generateUsername,
    initialVlan,
    nextDay,
    normalizeUsername,
    passwordProblems,
    takenUsername,
    toLocalInput,
    toSavedGuest,
    vlanField
} from "@/guests/guestRules";
import { ALLOWED_CHARS, SYMBOLS } from "@/../../typescript/src/types/isAllowedString";
import type { Settings } from "@/model/schemas";

function settings(over: Record<string, unknown> = {}): Settings {
    return {
        allowedVlans: [{ id: 0, name: "guest" }],
        defaultVlan: 0,
        vlanRequired: false,
        passwordLength: 8,
        usernameLength: 6,
        usernamePrefix: "g-",
        guestSSID: "guest",
        ...over
    } as unknown as Settings;
}

describe("vlanField", () => {
    it("is hidden without VLANs, optional or required per vlanRequired", () => {
        expect(vlanField(settings({ allowedVlans: [], vlanRequired: true }))).toEqual({ visible: false, required: false });
        expect(vlanField(settings({ vlanRequired: false }))).toEqual({ visible: true, required: false });
        expect(vlanField(settings({ vlanRequired: true }))).toEqual({ visible: true, required: true });
    });

    it.each([false, true])("a stored VLAN keeps the field, optional, when none are offered (vlanRequired: %s)", (vlanRequired) => {
        const none = settings({ allowedVlans: [], vlanRequired });
        expect(vlanField(none, 77)).toEqual({ visible: true, required: false });
        expect(vlanField(none, 0)).toEqual({ visible: true, required: false });
        expect(vlanField(none, null)).toEqual({ visible: false, required: false });
    });
});

describe("allowedSpecialChars", () => {
    it("limits custom special characters to ct-radius' set", () => {
        expect(allowedSpecialChars(settings({ specialChars: "!#?" }))).toBe("!?");
    });
    it("defaults to SYMBOLS, also when nothing valid is left", () => {
        expect(allowedSpecialChars(settings())).toBe(SYMBOLS);
        expect(allowedSpecialChars(settings({ specialChars: "#§ " }))).toBe(SYMBOLS);
    });
});

describe("passwordProblems", () => {
    it("accepts a good password", () => {
        expect(passwordProblems("abcdefg1!", settings())).toEqual([]);
    });
    it("reports short, no digit, no special", () => {
        expect(passwordProblems("abc", settings())).toEqual(["too-short", "no-digit", "no-special"]);
    });
    it("is invalid with umlaut or space and names the characters", () => {
        const problems = passwordProblems("abcdefä 1!", settings());
        expect(problems).toContain("invalid-chars:ä ");
    });
});

describe("local time", () => {
    it("round-trips", () => {
        const d = new Date(2026, 5, 1, 9, 30);
        expect(toLocalInput(d)).toBe("2026-06-01T09:30");
        expect(fromLocalInput("2026-06-01T09:30").getTime()).toBe(d.getTime());
    });
    it("round-trips across DST", () => {
        for (const s of ["2026-03-29T02:30", "2026-10-25T02:30"]) {
            const d = fromLocalInput(s);
            expect(fromLocalInput(toLocalInput(d)).getTime()).toBe(d.getTime());
        }
        expect(toLocalInput(fromLocalInput("2026-10-25T02:30"))).toBe("2026-10-25T02:30");
    });
});

describe("generators", () => {
    it("generated passwords only use allowed characters and contain a digit and a special", () => {
        for (let i = 0; i < 1000; i++) {
            const pw = generatePassword(10, SYMBOLS);
            expect(pw.length).toBeGreaterThanOrEqual(10);
            expect([...pw].every(c => ALLOWED_CHARS.includes(c))).toBe(true);
            expect(/\d/.test(pw)).toBe(true);
            expect([...pw].some(c => SYMBOLS.includes(c))).toBe(true);
        }
    });
    it("are deterministic with an injected random", () => {
        const mk = () => { let i = 0; return (n: number) => (i++ * 7) % n; };
        expect(generatePassword(12, SYMBOLS, mk())).toBe(generatePassword(12, SYMBOLS, mk()));
        expect(generateUsername(8, mk())).toBe(generateUsername(8, mk()));
        expect(generateUsername(8, mk())).toHaveLength(8);
    });
});

describe("toSavedGuest", () => {
    const base = {
        username: "g-abc",
        password: "pw",
        valid: { from: new Date("2026-06-01T07:30:00Z"), to: new Date("2026-06-02T07:30:00Z") },
        comment: undefined
    };
    it("has no assignedVlan key without VLAN", () => {
        expect("assignedVlan" in toSavedGuest({ ...base, assignedVlan: null })).toBe(false);
        expect("assignedVlan" in toSavedGuest({ ...base })).toBe(false);
    });
    it("keeps VLAN 0 and serialises dates", () => {
        const g = toSavedGuest({ ...base, assignedVlan: 0 });
        expect(g.assignedVlan).toBe(0);
        expect(g.valid.from).toBe("2026-06-01T07:30:00.000Z");
        expect(g.comment).toBe("");
    });
});

describe("initialVlan", () => {
    it("prefills a listed default, including VLAN 0", () => {
        expect(initialVlan(settings({ defaultVlan: 0 }))).toBe(0);
    });
    it("is null when the default is not listed", () => {
        expect(initialVlan(settings({ defaultVlan: 5 }))).toBeNull();
    });
    it("is null without VLANs", () => {
        expect(initialVlan(settings({ allowedVlans: [], defaultVlan: 0 }))).toBeNull();
    });
});

describe("takenUsername", () => {
    const entry = (valueId: number, username: string | null, raw = "") =>
        ({ valueId, guest: username === null ? null : { username }, raw });

    it("normalizes like the server (trim, lower case)", () => {
        expect(normalizeUsername("  Gast-ABC ")).toBe("gast-abc");
        expect(takenUsername([entry(1, "gast-abc")], "Gast-ABC ", null)).toBe("gast-abc");
        expect(takenUsername([entry(1, "gast-abc")], "gast-abd", null)).toBeNull();
    });

    it("skips the edited entry, reads faulty entries' raw JSON, ignores unreadable ones", () => {
        expect(takenUsername([entry(1, "gast-abc")], "gast-abc", 1)).toBeNull();
        expect(takenUsername([entry(2, null, JSON.stringify({ username: "GAST-ABC" }))], "gast-abc", 1)).toBe("GAST-ABC");
        expect(takenUsername([entry(3, null, "{not json")], "gast-abc", null)).toBeNull();
        expect(takenUsername([entry(4, null, JSON.stringify({ username: 5 }))], "5", null)).toBeNull();
    });
});

describe("duplicateIds", () => {
    const entry = (valueId: number, username: unknown) => ({ valueId, guest: null, raw: JSON.stringify({ username }) });

    it("returns every entry of every name used more than once", () => {
        const entries = [entry(1, "a"), entry(2, "b"), entry(3, " A "), entry(4, "c"), entry(5, "a"), entry(6, "C")];
        expect([...duplicateIds(entries)].sort()).toEqual([1, 3, 4, 5, 6]);
    });

    it("ignores unique and unreadable names", () => {
        expect(duplicateIds([])).toEqual(new Set());
        const broken = { valueId: 9, guest: null, raw: "{" };
        expect(duplicateIds([entry(1, "a"), entry(2, 5), entry(3, 5), broken, { ...broken, valueId: 10 }])).toEqual(new Set());
    });
});

describe("nextDay", () => {
    it("keeps the wall-clock time over the DST switches (TZ Europe/Berlin)", () => {
        expect(toLocalInput(nextDay(new Date(2027, 2, 27, 10, 0)))).toBe("2027-03-28T10:00");
        expect(toLocalInput(nextDay(new Date(2026, 9, 24, 10, 0)))).toBe("2026-10-25T10:00");
        expect(toLocalInput(nextDay(new Date(2026, 11, 31, 23, 30)))).toBe("2027-01-01T23:30");
    });
});
