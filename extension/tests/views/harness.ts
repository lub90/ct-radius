import { defineComponent, h, ref } from "vue";
import { mount, flushPromises } from "@vue/test-utils";
import vuetify from "@/ct-extension-utils/styles/vuetify";
import GuestForm from "@/components/GuestForm.vue";
import type { Settings } from "@/types/SettingsSchema";
import type { GuestFormValue } from "@/guests/guestRules";

export const baseSettings: Settings = {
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

export function baseGuest(over: Partial<GuestFormValue> = {}): GuestFormValue {
    return {
        username: "abcdef",
        password: "abcdefg1!",
        assignedVlan: null,
        valid: { from: new Date(2026, 2, 28, 22, 0), to: new Date(2026, 2, 29, 22, 0) },
        comment: "",
        ...over
    };
}

/** Mounts GuestForm the way the views do: the parent applies every `update` event to the guest it passes back. */
export async function mountForm(settings: Settings, guest: GuestFormValue) {
    const saved: GuestFormValue[] = [];
    const state = ref(guest);
    const Host = defineComponent({
        setup: () => () =>
            h(GuestForm, {
                guest: state.value,
                settings,
                onUpdate: (g: GuestFormValue) => (state.value = g),
                onSave: (g: GuestFormValue) => saved.push(g)
            })
    });
    const wrapper = mount(Host, { global: { plugins: [vuetify] }, attachTo: document.body });
    await settle();
    return { wrapper, saved, state };
}

/** Lets Vuetify's async validation finish. */
export async function settle() {
    await flushPromises();
    await new Promise(r => setTimeout(r, 0));
    await flushPromises();
}

export function saveButton(wrapper: ReturnType<typeof mount>) {
    const btn = wrapper.findAll("button").find(b => b.text() === "Save");
    if (!btn) throw new Error("Save button not found");
    return btn;
}
