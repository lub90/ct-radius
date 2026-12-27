<script setup lang="ts">
// Adapted from ct-pass-store extension/src/setup/SetupView.vue (seven steps, no backend, key, OAuth or service user)
/**
 * The setup and migration wizard (spec 8.5): reads what ChurchTools has (`loadFacts`), asks the planner for the next
 * step and shows its page. Every page writes its result to ChurchTools before the next one starts (step 6 only into
 * the session; step 7 writes `settings` last), then the facts are read again, so a reload or a second tab is the
 * normal path. Re-running it on a set-up installation starts at step 3 and shows every step prefilled.
 * Guests are never read or written here. The session lives only in this component and is dropped with it.
 */
import { computed, onBeforeUnmount, onMounted, reactive, ref, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';
import { Banner, PageHeader, StatusLine } from 'ct-extension-utils';
import { useServices } from '@/app/services';
import { loadContext, loadFacts, loadOperator, ModuleMissingError, type SetupContext } from './facts';
import ApiUserPage from './pages/ApiUserPage.vue';
import CategoriesPage from './pages/CategoriesPage.vue';
import DonePage from './pages/DonePage.vue';
import GroupPage from './pages/GroupPage.vue';
import RequirementsPage from './pages/RequirementsPage.vue';
import SettingsPage from './pages/SettingsPage.vue';
import { nextStep, STEPS, type SetupFacts, type StepId } from './plan';
import { newSession, type CreatedObject, type LeftoverGroup, type SetupSession, type SettingsDraft } from './session';

const { t } = useI18n();
const services = useServices();

const session: SetupSession = reactive(newSession());
const context = shallowRef<SetupContext | null>(null);
const facts = shallowRef<SetupFacts | null>(null);
const loading = ref(false);
const failed = ref<'load' | 'module' | null>(null);
/** Step 7 has written `settings`: the wizard stays on its last page. */
const finished = ref(false);
let alive = true;

const step = computed<StepId | null>(() => (finished.value ? 'done' : facts.value ? nextStep(facts.value, session) : null));
const stepNumber = computed(() => (step.value ? STEPS.indexOf(step.value) + 1 : 0));

async function refresh(): Promise<void> {
    loading.value = true;
    failed.value = null;
    try {
        context.value ??= await loadContext(services.ct);
        const next = await loadFacts(services.ct, services.store, session);
        if (alive) facts.value = next;
    } catch (e) {
        if (alive) failed.value = e instanceof ModuleMissingError ? 'module' : 'load';
    } finally {
        if (alive) loading.value = false;
    }
}

/** The operator check again right before a write step; when it fails the requirements page comes instead. */
async function recheck(): Promise<boolean> {
    if (!context.value || !facts.value) return false;
    const operator = await loadOperator(services.ct, context.value.me.id);
    if (!alive) return false;
    if (!operator.operator) facts.value = { ...facts.value, operator };
    return operator.operator;
}

function noteCreated(object: CreatedObject): void {
    session.created.push(object);
}

function noteLeftover(group: LeftoverGroup): void {
    if (!session.leftovers.some((g) => g.id === group.id)) session.leftovers.push(group);
}

function adminsChosen(groupId: number): void {
    session.admins = { groupId };
}

/** Steps 3 to 5: confirmed in this run. The next page waits for new facts: it must not ask about groups read earlier. */
function confirmed(id: keyof SetupSession['confirmed']): void {
    session.confirmed[id] = true;
    facts.value = null;
    void refresh();
}

function settingsDone(draft: SettingsDraft): void {
    session.settings = draft;
}

/** The settings changed since step 6: step 6 loads them again. */
function settingsStale(): void {
    session.settings = undefined;
    void refresh();
}

function finish(): void {
    finished.value = true;
}

const createdLines = computed(() => session.created.map((o) => t(`setup.created.${o.type}`, { name: o.name, id: o.id })));

onMounted(() => void refresh());
onBeforeUnmount(() => (alive = false));
</script>

<template>
    <section class="rg-setup">
        <PageHeader
            icon="settings"
            :title="t('setup.title')"
            :intro="t('setup.intro')"
        />
        <StatusLine
            v-if="loading && !facts"
            kind="loading"
            :text="t('setup.loading')"
        />
        <Banner
            v-else-if="failed && !facts"
            kind="error"
        >
            <p>{{ failed === 'module' ? t('setup.moduleMissing') : t('setup.loadFailed') }}</p>
            <div class="ceu-form-actions">
                <button
                    type="button"
                    class="ceu-btn ceu-btn--ghost"
                    @click="refresh"
                >
                    {{ t('setup.retry') }}
                </button>
            </div>
        </Banner>
        <template v-else-if="facts && context && step">
            <div
                class="rg-setup__progress"
                aria-hidden="true"
            >
                <i
                    v-for="(s, i) in STEPS"
                    :key="s"
                    :class="{ on: i < stepNumber }"
                />
            </div>
            <h2
                class="rg-setup__step"
                data-test="step-title"
            >
                {{ t('setup.stepOf', { n: stepNumber, total: STEPS.length, name: t(`setup.steps.${step}`) }) }}
            </h2>
            <Banner
                v-if="failed"
                kind="error"
            >
                <p>{{ t('setup.loadFailed') }}</p>
            </Banner>
            <RequirementsPage
                v-if="step === 'requirements'"
                :status="facts.operator"
                :busy="loading"
                @recheck="refresh"
            />
            <CategoriesPage
                v-else-if="step === 'categories'"
                :facts="facts"
                :context="context"
                :recheck="recheck"
                @created="noteCreated"
                @done="refresh"
            />
            <GroupPage
                v-else-if="step === 'admins' || step === 'managers'"
                :key="step"
                :role="step === 'admins' ? 'admins' : 'guestManagers'"
                :facts="facts"
                :context="context"
                :session="session"
                :recheck="recheck"
                @created="noteCreated"
                @admins="adminsChosen"
                @leftover="noteLeftover"
                @done="confirmed(step)"
            />
            <ApiUserPage
                v-else-if="step === 'apiUser'"
                :facts="facts"
                :recheck="recheck"
                @done="confirmed('apiUser')"
            />
            <SettingsPage
                v-else-if="step === 'settings'"
                @done="settingsDone"
            />
            <DonePage
                v-else-if="step === 'done'"
                :context="context"
                :session="session"
                :recheck="recheck"
                @finished="finish"
                @stale="settingsStale"
            />
        </template>
        <footer
            v-if="createdLines.length > 0"
            class="rg-setup__created"
        >
            <h3>{{ t('setup.created.title') }}</h3>
            <p>{{ t('setup.created.intro') }}</p>
            <ul>
                <li
                    v-for="(line, i) in createdLines"
                    :key="i"
                >
                    <bdi>{{ line }}</bdi>
                </li>
            </ul>
        </footer>
    </section>
</template>

<style scoped>
.rg-setup {
    display: flex;
    flex-direction: column;
    gap: var(--ceu-space-4);
    max-width: 40rem;
}
.rg-setup__progress {
    display: flex;
    gap: var(--ceu-space-1);
}
.rg-setup__progress i {
    flex: 1;
    height: 4px;
    border-radius: 2px;
    background: var(--ceu-divider);
}
.rg-setup__progress i.on {
    background: var(--ceu-accent);
}
.rg-setup__step {
    margin: 0;
    font-size: var(--ceu-size);
    font-weight: var(--ceu-weight-strong);
    color: var(--ceu-text-muted);
}
.rg-setup__created {
    margin-top: var(--ceu-space-4);
    padding-top: var(--ceu-space-3);
    border-top: 1px solid var(--ceu-divider);
    font-size: var(--ceu-size-sm);
}
.rg-setup__created h3 {
    margin: 0 0 var(--ceu-space-2);
    font-size: var(--ceu-size-sm);
    font-weight: var(--ceu-weight-strong);
}
.rg-setup__created p,
.rg-setup__created ul {
    margin: 0 0 var(--ceu-space-2);
}
</style>
