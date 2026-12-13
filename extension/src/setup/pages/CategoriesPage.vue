<script setup lang="ts">
// Adapted from ct-pass-store extension/src/setup/pages/CategoriesPage.vue
/**
 * Step 2 „Kategorien“: creates the missing ones of `settings`, `access` and `guests` (`ensureCategories`, which first
 * lets the operator see all of them, so an existing or hidden category is never created twice) and grants the
 * operator O1 on them (`grantOperator`, read back). Existing categories and their values are kept as they are.
 */
import { ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { CtForbiddenError } from 'ct-utils';
import { Banner, Pill, StatusLine } from 'ct-extension-utils';
import { useServices } from '@/app/services';
import type { SetupContext } from '../facts';
import type { SetupFacts } from '../plan';
import { ensureCategories, grantOperator, OperatorRightsNotEffectiveError } from '../provision/categories';
import { CATEGORY_NAMES } from '../rights';
import type { CreatedObject } from '../session';

const props = defineProps<{ facts: SetupFacts; context: SetupContext; recheck: () => Promise<boolean> }>();
const emit = defineEmits<{ created: [object: CreatedObject]; done: [] }>();
const { t } = useI18n();
const { ct } = useServices();

const running = ref(false);
const error = ref<string | null>(null);

async function run(): Promise<void> {
    if (running.value) return;
    running.value = true;
    error.value = null;
    try {
        if (!(await props.recheck())) return;
        const { ids, created } = await ensureCategories(ct, props.context.moduleId);
        for (const name of created) emit('created', { type: 'category', name, id: ids[name] });
        await grantOperator(ct, props.context.me.id, { catalog: await ct.permissionDefinitions(), categories: ids });
        emit('done');
    } catch (e) {
        if (e instanceof OperatorRightsNotEffectiveError) error.value = t('setup.categories.notEffective', { rights: e.missing.join(', ') });
        else if (e instanceof CtForbiddenError) error.value = t('setup.forbidden');
        else error.value = t('setup.failed');
    } finally {
        running.value = false;
    }
}
</script>

<template>
    <p>{{ t('setup.categories.intro') }}</p>
    <ul class="rg-setup__categories">
        <li
            v-for="name in CATEGORY_NAMES"
            :key="name"
        >
            <code>{{ name }}</code>
            <Pill :kind="facts.categories[name] ? 'ok' : 'neutral'">
                {{ facts.categories[name] ? t('setup.categories.ready') : t('setup.categories.todo') }}
            </Pill>
        </li>
    </ul>
    <StatusLine
        v-if="running"
        kind="loading"
        :text="t('setup.categories.running')"
    />
    <Banner
        v-if="error"
        kind="error"
    >
        <p>{{ error }}</p>
    </Banner>
    <div class="ceu-form-actions">
        <button
            type="button"
            class="ceu-btn ceu-btn--primary"
            data-test="categories-run"
            :disabled="running"
            @click="run"
        >
            {{ t('setup.categories.run') }}
        </button>
    </div>
</template>

<style scoped>
.rg-setup__categories {
    display: flex;
    flex-direction: column;
    gap: var(--ceu-space-2);
    margin: 0;
    padding: 0;
    list-style: none;
}
.rg-setup__categories li {
    display: flex;
    align-items: center;
    gap: var(--ceu-space-3);
}
</style>
