<script setup lang="ts">
/** Settings page „VLANs“: the list of allowed VLANs, the default and whether the guest form requires one. */
import { useI18n } from 'vue-i18n';
import { Banner, Field, Toggle } from 'ct-extension-utils';
import SettingsFormPage from './SettingsFormPage.vue';
import { useSettingsForm } from './useSettingsForm';

const { t } = useI18n();
const sf = useSettingsForm(['allowedVlans', 'defaultVlan', 'vlanRequired']);
const { form, errors } = sf;

function add(): void {
    const next = Math.max(-1, ...form.allowedVlans.map((v) => (Number.isFinite(v.id) ? v.id : -1))) + 1;
    form.allowedVlans.push({ id: next, name: '' });
}
function remove(index: number): void {
    form.allowedVlans.splice(index, 1);
}
</script>

<template>
    <SettingsFormPage
        icon="server"
        :title="t('settings.vlans.title')"
        :intro="t('settings.vlans.intro')"
        :form="sf"
    >
        <Banner
            kind="warning"
            data-test="reminder"
        >
            {{ t('settings.vlans.reminder') }}
        </Banner>

        <fieldset class="rg-vlans">
            <legend>{{ t('settings.vlans.list') }}</legend>
            <div
                v-for="(vlan, i) in form.allowedVlans"
                :key="i"
                class="rg-vlan-row"
                data-test="vlan-row"
            >
                <Field
                    :label="t('settings.vlans.id')"
                    :error="errors[`allowedVlans.${i}.id`]"
                >
                    <template #default="{ id, describedby, invalid }">
                        <input
                            :id="id"
                            v-model.number="vlan.id"
                            type="number"
                            min="0"
                            data-test="vlan-id"
                            :aria-describedby="describedby"
                            :aria-invalid="invalid"
                        >
                    </template>
                </Field>
                <Field
                    :label="t('settings.vlans.name')"
                    :error="errors[`allowedVlans.${i}.name`]"
                >
                    <template #default="{ id, describedby, invalid }">
                        <input
                            :id="id"
                            v-model="vlan.name"
                            type="text"
                            data-test="vlan-name"
                            :aria-describedby="describedby"
                            :aria-invalid="invalid"
                        >
                    </template>
                </Field>
                <button
                    type="button"
                    class="ceu-btn"
                    data-test="vlan-remove"
                    @click="remove(i)"
                >
                    {{ t('settings.vlans.remove') }}
                </button>
            </div>
            <button
                type="button"
                class="ceu-btn"
                data-test="vlan-add"
                @click="add"
            >
                {{ t('settings.vlans.add') }}
            </button>
        </fieldset>

        <Field
            :label="t('settings.vlans.default')"
            :help="t('settings.vlans.defaultHelp')"
            :error="errors.defaultVlan"
        >
            <template #default="{ id, describedby, invalid }">
                <select
                    :id="id"
                    v-model.number="form.defaultVlan"
                    data-test="default-vlan"
                    :aria-describedby="describedby"
                    :aria-invalid="invalid"
                >
                    <option
                        v-if="!form.allowedVlans.some((v) => v.id === form.defaultVlan)"
                        :value="form.defaultVlan"
                    >
                        {{ form.defaultVlan }}
                    </option>
                    <option
                        v-for="(v, i) in form.allowedVlans"
                        :key="i"
                        :value="v.id"
                    >
                        {{ v.name }} ({{ v.id }})
                    </option>
                </select>
            </template>
        </Field>

        <Toggle
            v-model="form.vlanRequired"
            :label="t('settings.vlans.required')"
            :help="t('settings.vlans.requiredHelp')"
        />
    </SettingsFormPage>
</template>

<style scoped>
.rg-vlans {
    display: flex;
    flex-direction: column;
    gap: var(--ceu-space-3);
    border: 0;
    padding: 0;
    margin: 0;
}
.rg-vlans legend {
    font-weight: var(--ceu-weight-strong);
    margin-bottom: var(--ceu-space-2);
}
.rg-vlan-row {
    display: grid;
    grid-template-columns: 7rem 1fr auto;
    gap: var(--ceu-space-3);
    align-items: end;
}
.rg-vlans > .ceu-btn {
    align-self: flex-start;
}
</style>
