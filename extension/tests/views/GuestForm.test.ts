import { afterEach, describe, expect, it } from "vitest";
import { generatePassword, generateUsername, allowedSpecialChars } from "@/guests/guestRules";
import { baseGuest, baseSettings, mountForm, saveButton, settle } from "./harness";

let current: { unmount(): void } | undefined;
afterEach(() => current?.unmount());

async function form(settings = baseSettings, guest = baseGuest()) {
    const m = await mountForm(settings, guest);
    current = m.wrapper;
    return m;
}

const hasVlan = (w: { text(): string }) => w.text().includes("Assigned VLAN");

describe("GuestForm", () => {
    it("VLAN field hidden when allowedVlans is empty", async () => {
        const { wrapper } = await form({ ...baseSettings, allowedVlans: [] });
        expect(hasVlan(wrapper)).toBe(false);
    });

    it("VLAN field required when vlanRequired", async () => {
        const { wrapper } = await form({ ...baseSettings, vlanRequired: true });
        expect(hasVlan(wrapper)).toBe(true);
        expect(wrapper.find(".v-select .v-field__clearable").exists()).toBe(false);
        // no VLAN chosen: the form is invalid and Save is disabled
        expect(saveButton(wrapper).attributes("disabled")).toBeDefined();
    });

    it("VLAN 0 satisfies a required VLAN", async () => {
        const { wrapper } = await form({ ...baseSettings, vlanRequired: true }, baseGuest({ assignedVlan: 0 }));
        expect(saveButton(wrapper).attributes("disabled")).toBeUndefined();
    });

    it("VLAN field clearable when not required", async () => {
        const { wrapper } = await form(baseSettings, baseGuest({ assignedVlan: 30 }));
        expect(hasVlan(wrapper)).toBe(true);
        expect(wrapper.find(".v-select .v-field__clearable").exists()).toBe(true);
        expect(saveButton(wrapper).attributes("disabled")).toBeUndefined();
    });

    it("saving without VLAN emits a guest without assignedVlan", async () => {
        const { wrapper, saved } = await form(baseSettings, baseGuest({ assignedVlan: null }));
        await wrapper.find("form").trigger("submit");
        await settle();
        expect(saved).toHaveLength(1);
        expect(saved[0].assignedVlan ?? null).toBeNull();
    });

    it("password with a refused character shows the allowed characters and disables Save", async () => {
        const { wrapper } = await form(baseSettings, baseGuest({ password: "abcdefg1!" }));
        expect(saveButton(wrapper).attributes("disabled")).toBeUndefined();

        const input = wrapper.findAll("input").find(i => i.element.value === "abcdefg1!")!;
        await input.setValue("abcdefg1! é");
        await settle();

        expect(saveButton(wrapper).attributes("disabled")).toBeDefined();
        const text = wrapper.text();
        expect(text).toContain("Not allowed:");
        expect(text).toContain("space");
        expect(text).toContain("Allowed: letters, digits and");
        for (const c of allowedSpecialChars(baseSettings)) expect(text).toContain(c);
    });

    it("generated username and password pass the form's check", async () => {
        const username = generateUsername(baseSettings.usernameLength);
        const password = generatePassword(baseSettings.passwordLength, allowedSpecialChars(baseSettings));
        const { wrapper } = await form(baseSettings, baseGuest({ username, password }));
        expect(saveButton(wrapper).attributes("disabled")).toBeUndefined();
        expect(wrapper.text()).not.toContain("Not allowed");
        expect(wrapper.text()).not.toContain("Must");
    });
});
