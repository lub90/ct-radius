<script setup lang="ts">
/** The fields of „VLANs“ (allowed VLANs, default, required) with the config.json reminder; settings page and wizard. */
import { useI18n } from 'vue-i18n';
import { Banner, Field, Toggle } from 'ct-extension-utils';
import type { Settings } from '@/model/schemas';

const form = defineModel<Pick<Settings, 'allowedVlans' | 'defaultVlan' | 'vlanRequired'>>('form', { required: true });
defineProps<{ errors: Record<string, string> }>();
const { t } = useI18n();

function add(): void {
    const next = Math.max(-1, ...form.value.allowedVlans.map((v) => (Number.isFinite(v.id) ? v.id : -1))) + 1;
    form.value.allowedVlans.push({ id: next, name: '' });
}
function remove(index: number): void {
    form.value.allowedVlans.splice(index, 1);
}
</script>

<template>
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
    <p
        v-if="errors.vlanRequired"
        class="rg-vlans__error"
        role="alert"
        data-test="vlan-required-error"
    >
        {{ errors.vlanRequired }}
    </p>
</template>

<style scoped>
.rg-vlans__error {
    margin: 0;
    color: var(--ceu-danger);
}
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
