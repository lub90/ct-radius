import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import vuetify from "@/ct-extension-utils/styles/vuetify";
import { saveButton, settle } from "./harness";

// Module boundary to ChurchTools: the views build an ExtensionData; replace it, no network.
const kv = vi.hoisted(() => ({
    settings: {} as Record<string, unknown>,
    stored: {} as Record<string, unknown>,
    updates: [] as { name: string; id: number; data: any }[],
    creates: [] as { name: string; data: any }[]
}));
vi.mock("@/ct-utils/lib/ExtensionData", () => ({
    ExtensionData: class {
        async getCategoryData() {
            return { value: JSON.stringify(kv.settings) };
        }
        async getCategoryEntry() {
            return { value: JSON.stringify(kv.stored) };
        }
        async updateCategoryEntry(name: string, id: number, data: any) {
            kv.updates.push({ name, id, data });
            return id;
        }
        async createCategoryEntry(name: string, data: any) {
            kv.creates.push({ name, data });
            return 1;
        }
    }
}));
const push = vi.hoisted(() => vi.fn());
vi.mock("vue-router", () => ({
    useRouter: () => ({ push }),
    useRoute: () => ({ params: { id: "7" } })
}));

import GuestEditView from "@/views/GuestEditView.vue";
import GuestCreateView from "@/views/GuestCreateView.vue";

const settings = {
    allowedVlans: [
        { id: 0, name: "Untagged" },
        { id: 30, name: "Guests" }
    ],
    defaultVlan: 30,
    vlanRequired: false,
    passwordLength: 8,
    usernameLength: 6,
    usernamePrefix: "guest-",
    guestSSID: "Guest"
};

let current: { unmount(): void } | undefined;
async function mountView(view: any) {
    const wrapper = mount(view, {
        global: { plugins: [vuetify], provide: { churchtoolsClient: {} } },
        attachTo: document.body
    });
    current = wrapper;
    await settle();
    return wrapper;
}

beforeEach(() => {
    kv.settings = { ...settings };
    kv.updates.length = 0;
    kv.creates.length = 0;
    push.mockClear();
});
afterEach(() => current?.unmount());

describe("GuestEditView", () => {
    it("editing keeps the local validity times unchanged", async () => {
        // DST starts 2026-03-29 in Berlin: from is CET (+1), to is CEST (+2)
        kv.stored = {
            username: "guest-abcdef",
            password: "abcdefg1!",
            valid: { from: "2026-03-28T21:00:00.000Z", to: "2026-03-29T20:30:00.000Z" },
            comment: "x"
        };
        const wrapper = await mountView(GuestEditView);
        const inputs = wrapper.findAll<HTMLInputElement>("input[type=datetime-local]");
        expect(inputs.map(i => i.element.value)).toEqual(["2026-03-28T22:00", "2026-03-29T22:30"]);

        // change only the comment, then save
        await wrapper.find("textarea").setValue("changed");
        await settle();
        await wrapper.find("form").trigger("submit");
        await settle();

        expect(kv.updates).toHaveLength(1);
        expect(kv.updates[0].id).toBe(7);
        expect(kv.updates[0].data.valid).toEqual({
            from: "2026-03-28T21:00:00.000Z",
            to: "2026-03-29T20:30:00.000Z"
        });
        expect(kv.updates[0].data.username).toBe("guest-abcdef");
        expect(kv.updates[0].data.comment).toBe("changed");
        expect("assignedVlan" in kv.updates[0].data).toBe(false);
    });

    it("editing a guest with a VLAN keeps it, and Save stays enabled", async () => {
        kv.stored = {
            username: "guest-abcdef",
            password: "abcdefg1!",
            assignedVlan: 0,
            valid: { from: "2026-01-10T10:00:00.000Z", to: "2026-01-11T10:00:00.000Z" },
            comment: ""
        };
        const wrapper = await mountView(GuestEditView);
        expect(saveButton(wrapper).attributes("disabled")).toBeUndefined();
        await wrapper.find("form").trigger("submit");
        await settle();
        expect(kv.updates[0].data.assignedVlan).toBe(0);
    });
});

describe("GuestCreateView", () => {
    it("VLAN pre-filled only with an offered VLAN", async () => {
        kv.settings = { ...settings, defaultVlan: 99 };
        const wrapper = await mountView(GuestCreateView);
        await wrapper.find("form").trigger("submit");
        await settle();
        expect(kv.creates).toHaveLength(1);
        expect("assignedVlan" in kv.creates[0].data).toBe(false);
    });

    it("pre-fills the default VLAN when it is offered", async () => {
        const wrapper = await mountView(GuestCreateView);
        await wrapper.find("form").trigger("submit");
        await settle();
        expect(kv.creates[0].data.assignedVlan).toBe(30);
        expect(kv.creates[0].data.username.startsWith("guest-")).toBe(true);
    });

    it("saving without a VLAN field stores no assignedVlan", async () => {
        kv.settings = { ...settings, allowedVlans: [] };
        const wrapper = await mountView(GuestCreateView);
        await wrapper.find("form").trigger("submit");
        await settle();
        expect("assignedVlan" in kv.creates[0].data).toBe(false);
    });
});
