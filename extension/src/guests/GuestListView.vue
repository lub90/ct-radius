<script setup lang="ts">
/** The guest list (spec 8.1): filter, one card per guest, delete behind a confirm dialog. */
import { computed, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRouter } from 'vue-router';
import { Banner, PageHeader, Pill, useConfirm } from 'ct-extension-utils';
import { useServices } from '@/app/services';
import { useAppStateHandle } from '@/app/useAppState';
import type { GuestUser } from '@/model/schemas';
import type { GuestEntry } from '@/store/repository';
import PrintShareBar from './PrintShareBar.vue';
import { duplicateIds } from './guestRules';
import { sortGuests } from './order';
import { guestStatus, matchesFilter, statusLabel, type GuestFilter } from './status';

const { t, locale } = useI18n();
const router = useRouter();
const confirm = useConfirm();
const services = useServices();
const app = useAppStateHandle();
const clock = (): Date => (services.now ?? (() => new Date()))();

const FILTERS: GuestFilter[] = ['valid', 'current', 'expired', 'permanent', 'all'];
const filter = ref<GuestFilter>('valid');
const entries = ref<GuestEntry[] | null>(null);
const loadFailed = ref(false);
const deleteFailed = ref(false);
const deleting = ref<number | null>(null);

onMounted(async () => {
    try {
        entries.value = await services.store.listGuests();
    } catch {
        loadFailed.value = true;
    }
});

type Card =
    | { kind: 'guest'; valueId: number; guest: GuestUser }
    | { kind: 'faulty'; valueId: number };

const cards = computed<Card[]>(() => {
    const now = clock();
    const all = entries.value ?? [];
    const good = all.flatMap((e) => (e.guest ? [{ valueId: e.valueId, guest: e.guest }] : []));
    const shown = sortGuests(good.filter((e) => matchesFilter(e.guest, filter.value, now)), now);
    const faulty = all.filter((e) => !e.guest).map((e): Card => ({ kind: 'faulty', valueId: e.valueId }));
    return [...shown.map((e): Card => ({ kind: 'guest', ...e })), ...faulty];
});

/** Guests whose username is used more than once: the server lets none of them in. */
const duplicates = computed(() => duplicateIds(entries.value ?? []));

const lang = computed(() => (locale.value === 'en' ? 'en' : 'de'));

function pill(g: GuestUser): { text: string; kind: 'ok' | 'neutral' | 'warning' } {
    const now = clock();
    const s = guestStatus(g, now);
    const kind = s.kind === 'permanent' ? 'warning' : s.kind === 'active' ? 'ok' : 'neutral';
    return { text: statusLabel(s, now, t, lang.value), kind };
}

function details(g: GuestUser): string {
    const parts: string[] = [];
    if (g.assignedVlan !== undefined) {
        const name = app.settings.value?.allowedVlans.find((v) => v.id === g.assignedVlan)?.name;
        parts.push(name === undefined ? t('guests.vlanId', { id: g.assignedVlan }) : t('guests.vlanNamed', { name, id: g.assignedVlan }));
    }
    const line = parts.join('');
    return g.comment ? `${line} · ${t('guests.note', { note: g.comment })}`.replace(/^ · /, '') : line;
}

async function remove(valueId: number, name: string): Promise<void> {
    deleteFailed.value = false;
    const answer = await confirm({
        title: t('guests.deleteTitle'),
        text: t('guests.deleteText'),
        confirmLabel: t('guests.deleteConfirm'),
        cancelLabel: t('guests.deleteCancel'),
        danger: true,
        subject: { name },
    });
    if (!answer.confirmed) return;
    deleting.value = valueId;
    try {
        await services.store.deleteGuest(valueId);
        entries.value = (entries.value ?? []).filter((e) => e.valueId !== valueId);
    } catch {
        deleteFailed.value = true;
    } finally {
        deleting.value = null;
    }
}
</script>

<template>
    <PageHeader
        icon="people"
        :title="t('guests.title')"
        :intro="t('guests.intro')"
    >
        <template #actions>
            <button
                type="button"
                class="ceu-btn ceu-btn--create"
                @click="router.push('/guests/new')"
            >
                {{ t('guests.create') }}
            </button>
        </template>
    </PageHeader>

    <div
        class="rg-filters"
        role="group"
        :aria-label="t('guests.filterLabel')"
    >
        <button
            v-for="f in FILTERS"
            :key="f"
            type="button"
            class="ceu-btn rg-filter"
            :class="{ 'ceu-btn--primary': filter === f }"
            :aria-pressed="filter === f"
            @click="filter = f"
        >
            {{ t(`guests.filter.${f}`) }}
        </button>
    </div>

    <Banner
        v-if="loadFailed"
        kind="error"
    >
        {{ t('guests.loadError') }}
    </Banner>
    <Banner
        v-if="deleteFailed"
        kind="error"
    >
        {{ t('guests.deleteError') }}
    </Banner>
    <p
        v-if="entries === null && !loadFailed"
        class="rg-muted"
    >
        {{ t('guests.loading') }}
    </p>
    <p
        v-else-if="entries !== null && cards.length === 0"
        class="rg-muted"
    >
        {{ t('guests.empty') }}
    </p>

    <ul class="rg-list">
        <li
            v-for="card in cards"
            :key="card.valueId"
            class="rg-card"
            data-test="guest-card"
        >
            <template v-if="card.kind === 'guest'">
                <div class="rg-main">
                    <div class="rg-top">
                        <strong class="rg-name">{{ card.guest.username }}</strong>
                        <Pill :kind="pill(card.guest).kind">
                            {{ pill(card.guest).text }}
                        </Pill>
                        <Pill
                            v-if="duplicates.has(card.valueId)"
                            kind="warning"
                        >
                            {{ t('guests.duplicate') }}
                        </Pill>
                    </div>
                    <p
                        v-if="details(card.guest)"
                        class="rg-muted rg-details"
                    >
                        {{ details(card.guest) }}
                    </p>
                    <p
                        v-if="duplicates.has(card.valueId)"
                        class="rg-details rg-duplicate"
                        data-test="duplicate"
                    >
                        {{ t('guests.duplicateHint') }}
                    </p>
                </div>
                <div class="rg-actions">
                    <button
                        type="button"
                        class="ceu-btn"
                        @click="router.push(`/guests/${card.valueId}/edit`)"
                    >
                        {{ t('guests.edit') }}
                    </button>
                    <button
                        type="button"
                        class="ceu-btn ceu-btn--danger"
                        :disabled="deleting === card.valueId"
                        @click="remove(card.valueId, card.guest.username)"
                    >
                        {{ t('guests.delete') }}
                    </button>
                </div>
                <PrintShareBar :guest="card.guest" />
            </template>
            <template v-else>
                <div class="rg-main">
                    <strong class="rg-name">{{ t('guests.faulty', { id: card.valueId }) }}</strong>
                    <p class="rg-muted rg-details">
                        {{ t('guests.faultyHint') }}
                    </p>
                    <p
                        v-if="duplicates.has(card.valueId)"
                        class="rg-details rg-duplicate"
                        data-test="duplicate"
                    >
                        {{ t('guests.duplicateHint') }}
                    </p>
                </div>
                <div class="rg-actions">
                    <button
                        type="button"
                        class="ceu-btn ceu-btn--danger"
                        :disabled="deleting === card.valueId"
                        @click="remove(card.valueId, t('guests.faulty', { id: card.valueId }))"
                    >
                        {{ t('guests.delete') }}
                    </button>
                </div>
            </template>
        </li>
    </ul>

    <p class="rg-muted rg-footer">
        {{ t('guests.footer') }}
    </p>
</template>

<style scoped>
.rg-filters {
    display: flex;
    flex-wrap: wrap;
    gap: var(--ceu-space-2);
    margin: var(--ceu-space-5) 0 var(--ceu-space-4);
}
.rg-list {
    display: flex;
    flex-direction: column;
    gap: var(--ceu-space-3);
    margin: var(--ceu-space-4) 0;
    padding: 0;
    list-style: none;
}
.rg-card {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--ceu-space-3);
    padding: var(--ceu-space-4);
    border: 1px solid var(--ceu-divider);
    border-radius: var(--ceu-radius-lg);
    background: var(--ceu-surface);
    box-shadow: var(--ceu-shadow-card);
}
.rg-main {
    flex: 1 1 16rem;
    min-width: 0;
}
.rg-top {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--ceu-space-2) var(--ceu-space-3);
}
.rg-name {
    overflow-wrap: anywhere;
}
.rg-details {
    margin: var(--ceu-space-1) 0 0;
    overflow-wrap: anywhere;
}
.rg-actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--ceu-space-2);
}
.rg-muted {
    color: var(--ceu-text-muted);
}
.rg-duplicate {
    font-weight: var(--ceu-weight-strong);
}
.rg-footer {
    font-size: var(--ceu-size-sm);
}
</style>
