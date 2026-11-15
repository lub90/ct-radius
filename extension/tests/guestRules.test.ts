import { describe, expect, it } from "vitest";
import {
    allowedSpecialChars,
    fromLocalInput,
    generatePassword,
    generateUsername,
    initialVlan,
    passwordProblems,
    toLocalInput,
    toSavedGuest,
    vlanField
} from "@/guests/guestRules";
import { ALLOWED_CHARS, SYMBOLS } from "@/../../typescript/src/types/isAllowedString";
import { SettingsSchema } from "@/types/SettingsSchema";
import type { Settings } from "@/types/SettingsSchema";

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
    } as Settings;
}

describe("vlanField", () => {
    it("is hidden without VLANs, optional or required per vlanRequired", () => {
        expect(vlanField(settings({ allowedVlans: [], vlanRequired: true }))).toEqual({ visible: false, required: false });
        expect(vlanField(settings({ vlanRequired: false }))).toEqual({ visible: true, required: false });
        expect(vlanField(settings({ vlanRequired: true }))).toEqual({ visible: true, required: true });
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

describe("SettingsSchema", () => {
    it("keeps the optional specialChars setting", () => {
        const parsed = SettingsSchema.parse({ ...settings(), specialChars: "!?" });
        expect(parsed.specialChars).toBe("!?");
        expect(allowedSpecialChars(parsed)).toBe("!?");
    });
});
