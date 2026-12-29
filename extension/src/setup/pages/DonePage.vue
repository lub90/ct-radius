<script setup lang="ts">
/**
 * Step 7 „Fertig“ (spec 8.5): asks once per recipient (name, ID, members, rights), then grants the rights table to both groups and the API user (`save` only), runs the rights
 * check and writes `settings` with `schema` last (`finishSetup`). Rights that don't read back stop it before
 * `settings` is written and are listed; other findings (rights outside the table, unreadable parts) are only counted,
 * the access page shows them. Afterwards the app reads ChurchTools again and leaves the setup.
 */
import { onBeforeUnmount, ref, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRouter } from 'vue-router';
import { CtForbiddenError } from 'ct-utils';
import { Banner, StatusLine, isolate } from 'ct-extension-utils';
import { useServices } from '@/app/services';
import { useAppStateHandle } from '@/app/useAppState';
import type { RightsFinding } from '../check-rights';
import type { SetupContext } from '../facts';
import { loadRecipients, tableRights } from '../grants';
import { AccessChangedError } from '../group-change';
import { useGrantConfirm } from '../useGrantConfirm';
import { blocking, finishSetup, RightsMissingError } from '../provision/finish';
import type { SetupSession } from '../session';
import { ConflictError } from '@/store/repository';

const props = defineProps<{ context: SetupContext; session: SetupSession; recheck: () => Promise<boolean> }>();
/** `stale`: the settings changed since step 6, which has to load them again. */
const emit = defineEmits<{ finished: []; stale: [] }>();
const { t } = useI18n();
const { ct, store } = useServices();
const app = useAppStateHandle();
const router = useRouter();
const confirmGrants = useGrantConfirm();

let alive = true;
onBeforeUnmount(() => {
    alive = false;
});
const running = ref(false);
const finished = ref(false);
const error = ref<string | null>(null);
const missing = shallowRef<RightsFinding[]>([]);
const others = ref(0);
const conflict = ref(false);
/** Groups that may hold rights after a stopped change in steps 3 or 4, and that aren't used now. */
const leftovers = ref('');

const holderName = (h: RightsFinding['holder']): string => (typeof h === 'string' ? t(`access.check.holders.${h}`) : isolate(h.name));
function findingText(f: RightsFinding): string {
    const params = { holder: holderName(f.holder), right: f.right, on: f.category ? t('access.check.on', { category: f.category }) : '' };
    return f.kind === 'group-missing' ? t('access.check.groupMissing', params) : t('access.check.missing', params);
}

async function run(): Promise<void> {
    const draft = props.session.settings;
    if (running.value || !draft) return;
    running.value = true;
    error.value = null;
    conflict.value = false;
    missing.value = [];
    try {
        if (!(await props.recheck())) return;
        const access = await store.readAccess();
        if (access.state !== 'ok') throw new Error(`access is not stored (${access.state})`);
        let recipients;
        try {
            recipients = await loadRecipients(ct, access.value, tableRights());
        } catch {
            error.value = t('access.grant.unreadable');
            return;
        }
        if (!alive || !(await confirmGrants(recipients)) || !alive) return;
        const result = await finishSetup(ct, store, props.context.moduleId, draft, access.value);
        const used = Object.values(access.value.groups).map((g) => g.groupId);
        leftovers.value = props.session.leftovers.filter((g) => !used.includes(g.id)).map((g) => `${isolate(g.name)} (ID ${g.id})`).join(', ');
        others.value = result.findings.filter((f) => f.kind !== 'ok').length;
        finished.value = true;
        emit('finished');
    } catch (e) {
        if (e instanceof RightsMissingError) {
            // One line per right and holder (a group's rows repeat per role).
            const seen = new Set<string>();
            missing.value = blocking(e.findings).filter((f) => {
                const key = findingText(f);
                return !seen.has(key) && (seen.add(key), true);
            });
            error.value = t('setup.done.missing');
        } else if (e instanceof ConflictError) {
            conflict.value = true;
            error.value = t('setup.done.conflict');
        } else if (e instanceof AccessChangedError) error.value = t('access.grant.changed');
        else error.value = e instanceof CtForbiddenError ? t('setup.forbidden') : t('setup.failed');
    } finally {
        running.value = false;
    }
}

async function toGuests(): Promise<void> {
    await app.reload();
    await router.push('/guests');
}
</script>

<template>
    <template v-if="finished">
        <Banner
            kind="info"
            data-test="finished"
        >
            <p>{{ t('setup.done.finished') }}</p>
            <p v-if="others > 0">
                {{ t('setup.done.others', { n: others }, others) }}
            </p>
        </Banner>
        <Banner
            v-if="leftovers"
            kind="warning"
            data-test="leftovers"
        >
            <p>{{ t('setup.done.leftovers', { groups: leftovers }) }}</p>
        </Banner>
        <div class="ceu-form-actions">
            <button
                type="button"
                class="ceu-btn ceu-btn--primary"
                data-test="to-guests"
                @click="toGuests"
            >
                {{ t('setup.done.toGuests') }}
            </button>
        </div>
    </template>
    <template v-else>
        <p>{{ t('setup.done.intro') }}</p>
        <StatusLine
            v-if="running"
            kind="loading"
            :text="t('setup.done.running')"
        />
        <Banner
            v-if="error"
            kind="error"
        >
            <p>{{ error }}</p>
            <ul v-if="missing.length > 0">
                <li
                    v-for="(f, i) in missing"
                    :key="i"
                >
                    {{ findingText(f) }}
                </li>
            </ul>
        </Banner>
        <div class="ceu-form-actions">
            <button
                v-if="conflict"
                type="button"
                class="ceu-btn ceu-btn--primary"
                data-test="reload-settings"
                @click="emit('stale')"
            >
                {{ t('setup.done.reloadSettings') }}
            </button>
            <button
                v-else
                type="button"
                class="ceu-btn ceu-btn--primary"
                data-test="finish"
                :disabled="running"
                @click="run"
            >
                {{ t('setup.done.run') }}
            </button>
        </div>
    </template>
</template>
