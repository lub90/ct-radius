<script setup lang="ts">
/** Print, share and copy for one guest (spec 8.3). Printing renders the slip into a print-only container: no popup. */
import { computed, nextTick, onBeforeUnmount, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { StatusLine, Toggle } from 'ct-extension-utils';
import { useServices } from '@/app/services';
import { useAppStateHandle } from '@/app/useAppState';
import type { GuestUser } from '@/model/schemas';
import GuestSlip from './GuestSlip.vue';
import { copyText, shareGuest } from './share';
import { shareText, slipContent } from './slip';

const props = defineProps<{ guest: GuestUser }>();

const { t, locale } = useI18n();
const services = useServices();
const app = useAppStateHandle();

const withNote = ref(false);
const printing = ref(false);
const status = ref<'copied' | 'shared' | null>(null);
const manualText = ref<string | null>(null);

const hasNote = computed(() => !!props.guest.comment?.trim());

const content = computed(() => {
    const settings = app.settings.value;
    if (!settings) return null;
    return slipContent(props.guest, settings, {
        withNote: withNote.value,
        now: (services.now ?? (() => new Date()))(),
        locale: locale.value === 'en' ? 'en' : 'de',
        t,
    });
});

/** The body class that hides the page for the slip's print; set only while the slip is printed (spec 8.3). */
const PRINTING_CLASS = 'ctr-printing';
/** Fallback when a browser never sends `afterprint`. */
const PRINT_FALLBACK_MS = 60_000;
let fallback: ReturnType<typeof setTimeout> | undefined;

/**
 * Ends the slip's print: removes the container and the body class. Phones (Android Chrome, iOS Safari) return from
 * `window.print()` at once and render later, so this waits for `afterprint` (or the fallback), not for the return.
 */
function endPrint(): void {
    window.removeEventListener('afterprint', endPrint);
    if (fallback !== undefined) clearTimeout(fallback);
    fallback = undefined;
    document.body.classList.remove(PRINTING_CLASS);
    printing.value = false;
}

async function print(): Promise<void> {
    if (!content.value) return;
    endPrint();
    printing.value = true;
    document.body.classList.add(PRINTING_CLASS);
    window.addEventListener('afterprint', endPrint);
    fallback = setTimeout(endPrint, PRINT_FALLBACK_MS);
    await nextTick();
    try {
        (services.print ?? (() => window.print()))();
    } catch (e) {
        endPrint();
        throw e;
    }
}

onBeforeUnmount(endPrint);

function text(): string | null {
    if (!content.value) return null;
    return shareText(content.value, {
        network: t('slip.ssid'),
        username: t('slip.username'),
        password: t('slip.password'),
        valid: t('slip.valid'),
        note: t('slip.note'),
    });
}

function report(r: 'shared' | 'copied' | 'cancelled' | 'manual', body: string): void {
    manualText.value = r === 'manual' ? body : null;
    status.value = r === 'shared' || r === 'copied' ? r : null;
}

async function share(): Promise<void> {
    const body = text();
    if (body === null) return;
    report(await shareGuest(body, services.share ?? {}), body);
}

async function copy(): Promise<void> {
    const body = text();
    if (body === null) return;
    report(await copyText(body, services.share ?? {}), body);
}
</script>

<template>
    <div
        class="rg-bar"
        data-test="print-share-bar"
    >
        <div class="rg-bar__buttons">
            <button
                type="button"
                class="ceu-btn"
                data-test="print"
                @click="print"
            >
                {{ t('slip.print') }}
            </button>
            <button
                type="button"
                class="ceu-btn"
                data-test="share"
                @click="share"
            >
                {{ t('slip.share') }}
            </button>
            <button
                type="button"
                class="ceu-btn"
                data-test="copy"
                @click="copy"
            >
                {{ t('slip.copy') }}
            </button>
        </div>
        <Toggle
            v-if="hasNote"
            v-model="withNote"
            :label="t('slip.withNote')"
        />
        <StatusLine
            v-if="status"
            kind="empty"
            :text="t(status === 'copied' ? 'slip.copied' : 'slip.shared')"
        />
        <div v-if="manualText !== null">
            <p class="rg-bar__hint">
                {{ t('slip.manual') }}
            </p>
            <textarea
                class="rg-bar__manual"
                data-test="manual-text"
                readonly
                rows="8"
                :value="manualText"
                @focus="($event.target as HTMLTextAreaElement).select()"
            />
        </div>
        <Teleport to="body">
            <div
                v-if="printing && content"
                class="print-slip"
                data-test="print-slip"
            >
                <GuestSlip :content="content" />
            </div>
        </Teleport>
    </div>
</template>

<style>
.print-slip {
    display: none;
}
@page {
    size: A4 portrait;
    margin: 20mm;
}
@media print {
    body.ctr-printing > *:not(.print-slip) {
        display: none !important;
    }
    body.ctr-printing > .print-slip {
        display: block !important;
    }
}
</style>

<style scoped>
.rg-bar {
    display: flex;
    flex-direction: column;
    gap: var(--ceu-space-3);
    flex: 1 1 100%;
}
.rg-bar__buttons {
    display: flex;
    flex-wrap: wrap;
    gap: var(--ceu-space-2);
}
.rg-bar__hint {
    margin: 0 0 var(--ceu-space-2);
    color: var(--ceu-text-muted);
}
.rg-bar__manual {
    width: 100%;
    font-family: monospace;
}
</style>
