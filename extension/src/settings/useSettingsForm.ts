// Adapted from ct-pass-store extension/src/admin/useSettingsForm.ts (reduced to the one `settings` value of ct-radius)
import { computed, nextTick, onMounted, reactive, ref, watch, type ComputedRef, type Ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { z } from 'zod';
import { useServices } from '@/app/services';
import { prefixMessage } from '@/guests/guestRules';
import { useAppStateHandle } from '@/app/useAppState';
import type { Settings } from '@/model/schemas';
import { ConflictError } from '@/store/repository';

export type SettingsFields<K extends keyof Settings> = Pick<Settings, K>;

export interface SettingsForm<K extends keyof Settings> {
    /** The working copy of this page's fields only; edit it directly. */
    form: SettingsFields<K>;
    /** Field messages by path (`usernameLength`, `allowedVlans.1.id`, `defaultVlan` …); empty when everything is fine. */
    errors: ComputedRef<Record<string, string>>;
    valid: ComputedRef<boolean>;
    /** The settings were read and `form` is filled. */
    ready: Ref<boolean>;
    loadError: Ref<boolean>;
    saveError: Ref<boolean>;
    saving: Ref<boolean>;
    /** Set by a successful save, cleared by the next edit. */
    saved: Ref<boolean>;
    /** The stored settings changed since this page read them: nothing was written, the form values stay. */
    conflict: Ref<boolean>;
    save(): Promise<void>;
}

const copy = <T>(value: T): T => (value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T));
const blank = (s: string | undefined): boolean => s === undefined || s.trim() === '';

/**
 * The field messages of the settings form, by path (`usernameLength`, `allowedVlans.1.id`, `defaultVlan` …), for the
 * `fields` a page edits. Shared with the setup wizard's step 6. The default VLAN must be in a non-empty list (an empty
 * list means "no VLAN", docs/ct-guests.md), and an empty list can't be required.
 */
export function settingsErrors(f: Partial<Settings>, fields: readonly (keyof Settings)[], t: (key: string, params?: Record<string, string>) => string): Record<string, string> {
    const out: Record<string, string> = {};
    const has = (k: keyof Settings): boolean => fields.includes(k);
    const check = (path: string, schema: z.ZodType, value: unknown): void => {
        const r = schema.safeParse(value);
        if (!r.success) out[path] = r.error.issues[0]?.message ?? '';
    };
    const length = z.number({ message: t('settings.errLength') }).int(t('settings.errLength')).min(1, t('settings.errLength'));
    const text = (message: string) => z.string({ message }).trim().min(1, message);
    if (has('usernameLength')) check('usernameLength', length, f.usernameLength);
    if (has('passwordLength')) check('passwordLength', length, f.passwordLength);
    if (has('usernamePrefix')) check('usernamePrefix', text(t('settings.errPrefix')), f.usernamePrefix);
    if (has('usernamePrefix') && !out.usernamePrefix) {
        const problem = prefixMessage(f.usernamePrefix ?? '', { space: t('guestForm.space'), invisible: t('username.invisible') });
        if (problem) out.usernamePrefix = t(problem.key, problem.params);
    }
    if (has('guestSSID')) check('guestSSID', text(t('settings.errSsid')), f.guestSSID);
    if (has('allowedVlans') && f.allowedVlans) {
        const seen = new Set<number>();
        f.allowedVlans.forEach((v, i) => {
            check(`allowedVlans.${i}.id`, z.number({ message: t('settings.errVlanId') }).int(t('settings.errVlanId')).min(0, t('settings.errVlanId')), v.id);
            check(`allowedVlans.${i}.name`, text(t('settings.errVlanName')), v.name);
            if (!out[`allowedVlans.${i}.id`] && seen.has(v.id)) out[`allowedVlans.${i}.id`] = t('settings.errVlanDuplicate');
            seen.add(v.id);
        });
    }
    if (has('defaultVlan') && has('allowedVlans') && f.allowedVlans && f.allowedVlans.length > 0 && !f.allowedVlans.some((v) => v.id === f.defaultVlan)) {
        out.defaultVlan = t('settings.errDefaultVlan');
    }
    // docs/ct-guests.md: required with an empty list is a configuration error (no guest could log in).
    if (has('vlanRequired') && has('allowedVlans') && f.vlanRequired === true && f.allowedVlans?.length === 0) {
        out.vlanRequired = t('settings.errVlanRequiredEmpty');
    }
    return out;
}

/** Empty optional texts are left out of the stored value (`next` is changed and returned). */
export function normalizeSettings<T extends Partial<Settings>>(next: T): T {
    if (next.specialChars !== undefined && next.specialChars === '') delete next.specialChars;
    if (next.slip) {
        const slip: Settings['slip'] = {};
        for (const k of ['heading', 'subline', 'infoText'] as const) if (!blank(next.slip[k])) slip[k] = next.slip[k];
        next.slip = slip;
    }
    return next;
}

/**
 * Loads the settings, edits `fields` of them and saves with the loaded revision. The page keeps a copy of the whole
 * stored value and replaces only its own fields on save, so other pages' fields are never touched.
 */
export function useSettingsForm<K extends keyof Settings>(fields: K[]): SettingsForm<K> {
    const { t } = useI18n();
    const { store } = useServices();
    const app = useAppStateHandle();

    const form = reactive({}) as SettingsFields<K>;
    const ready = ref(false);
    const loadError = ref(false);
    const saveError = ref(false);
    const saving = ref(false);
    const saved = ref(false);
    const conflict = ref(false);
    let full: Settings | null = null;

    onMounted(async () => {
        try {
            const read = await store.readSettings();
            if (read.state !== 'ok') {
                loadError.value = true;
                return;
            }
            full = read.value;
            for (const k of fields) (form as Record<string, unknown>)[k] = copy(read.value[k]);
            ready.value = true;
        } catch {
            loadError.value = true;
        }
    });

    watch(form, () => {
        saved.value = false;
    }, { deep: true });

    const errors = computed<Record<string, string>>(() => settingsErrors(form as Partial<Settings>, fields, t));
    const valid = computed(() => Object.keys(errors.value).length === 0);

    async function save(): Promise<void> {
        if (!full || !valid.value || saving.value) return;
        saving.value = true;
        saveError.value = false;
        saved.value = false;
        try {
            const { schema: _schema, revision, ...rest } = full;
            void _schema;
            const base = rest as Record<string, unknown>;
            for (const k of fields) delete base[k];
            const result = await store.saveSettings({ ...base, ...normalizeSettings(copy(form) as Partial<Settings>) } as Omit<Settings, 'schema' | 'revision'>, revision);
            full = result;
            for (const k of fields) (form as Record<string, unknown>)[k] = copy(result[k]);
            await nextTick(); // the watch reacting to the refreshed fields must not clear the message
            saved.value = true;
            conflict.value = false;
            await app.reload();
        } catch (e) {
            if (e instanceof ConflictError) conflict.value = true;
            else saveError.value = true;
        } finally {
            saving.value = false;
        }
    }

    return { form, errors, valid, ready, loadError, saveError, saving, saved, conflict, save };
}
