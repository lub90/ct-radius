<template>
  <BaseLayout>
    <template #title>
      Create Guest User
    </template>

    <LoadingGuard :state="loadingState" :error="loadingError" loading-text="Loading settings…">
      <GuestForm
        :guest="form"
        :settings="settings"
        @update="updateGuest"
        @save="saveGuest"
        @cancel="cancel"
      />

    </LoadingGuard>
  </BaseLayout>
</template>

<script setup lang="ts">
import { ref, inject } from "vue";
import { useRouter } from "vue-router";
import BaseLayout from "../layouts/BaseLayout.vue";
import GuestForm from "../components/GuestForm.vue";
import LoadingGuard from "@/ct-extension-utils/components/LoadingGuard.vue";
import { loadWithState } from "@/ct-extension-utils/composables/loadWithState";
import { ExtensionData } from "@/ct-utils/lib/ExtensionData";
import { EXTENSION } from "@/constants";
import { SettingsSchema } from "@/types/SettingsSchema";
import type { Settings } from "@/types/SettingsSchema";
import {
  allowedSpecialChars,
  generatePassword,
  generateUsername,
  toSavedGuest,
  initialVlan,
  vlanField,
  type GuestFormValue
} from "@/guests/guestRules";

// Router + CT client
const router = useRouter();
const churchtoolsClient = inject<any>("churchtoolsClient");

// Extension data handler
const extensionData = new ExtensionData(churchtoolsClient, EXTENSION.KEY);

// Reactive settings
const settings = ref<Settings | null>(null);

// Initial form state
const form = ref<GuestFormValue>({
  username: "",
  password: "",
  assignedVlan: null,
  valid: {
    from: new Date(),
    to: new Date(Date.now() + 24 * 60 * 60 * 1000)
  },
  comment: ""
});

// Load settings
const {
  state: loadingState,
  error: loadingError
} = loadWithState(async () => {
  const raw = await extensionData.getCategoryData("settings", true);
  settings.value = SettingsSchema.parse(JSON.parse(raw.value));

  // Pre-fill username prefix
  form.value.username = generateUsername(settings.value.usernameLength);
  form.value.password = generatePassword(
    settings.value.passwordLength,
    allowedSpecialChars(settings.value)
  );
  form.value.assignedVlan = initialVlan(settings.value);
});

// Update handler from GuestForm
function updateGuest(updatedGuest: GuestFormValue) {
  form.value = updatedGuest;
}


// Save handler
async function saveGuest(guest: GuestFormValue) {
  if (!settings.value) return;

  const entry = toSavedGuest({
    ...guest,
    username: settings.value.usernamePrefix + guest.username,
    assignedVlan: vlanField(settings.value).visible ? guest.assignedVlan : null
  });

  await extensionData.createCategoryEntry("guests", entry);

  router.push(`${EXTENSION.URL_PREFIX}/guests`);
}

// Cancel handler
function cancel() {
  router.push(`${EXTENSION.URL_PREFIX}/guests`);
}
</script>
