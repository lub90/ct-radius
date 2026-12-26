import type { KvBackend } from 'ct-utils';
import type { ZodType } from 'zod';
import {
    AccessSchema,
    GuestUserSchema,
    LegacySettingsSchema,
    SCHEMA_VERSION,
    SettingsSchema,
    type Access,
    type GuestUser,
    type LegacySettings,
    type Settings,
} from '@/model/schemas';

export type Read<T> =
    | { state: 'missing' }
    | { state: 'legacy'; value: LegacySettings; valueId: number } // settings only: valid old value, no schema
    | { state: 'invalid'; issues: string[]; valueId: number }
    | { state: 'newer'; schema: number }
    | { state: 'duplicates'; valueIds: number[] }
    | { state: 'ok'; value: T; valueId: number };

export interface GuestEntry {
    valueId: number;
    guest: GuestUser | null;
    issues?: string[];
    raw: string;
}

/** The stored revision is not the expected one (or the category changed under the caller). */
export class ConflictError extends Error {}

const CATEGORY = { settings: 'settings', access: 'access', guests: 'guests' } as const;

function issuesOf(error: { issues: readonly { path: PropertyKey[]; message: string }[] }): string[] {
    return error.issues.map((i) => `${i.path.map(String).join('.') || '(value)'}: ${i.message}`);
}

function parseJson(text: string): { ok: true; value: unknown } | { ok: false } {
    try {
        return { ok: true, value: JSON.parse(text) };
    } catch {
        return { ok: false };
    }
}

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

/** The one-value categories `settings` and `access` (revisioned, conflict-checked) and the many-value `guests`. */
export class RadiusStore {
    private readonly kv: KvBackend;

    constructor(kv: KvBackend) {
        this.kv = kv;
    }

    readSettings(): Promise<Read<Settings>> {
        return this.read(CATEGORY.settings, SettingsSchema, LegacySettingsSchema);
    }

    readAccess(): Promise<Read<Access>> {
        return this.read(CATEGORY.access, AccessSchema);
    }

    /**
     * `expectedRevision === null`: create if missing, or overwrite a `legacy` or `invalid` value in place (same value
     * id, revision 1); an `ok` value throws `ConflictError`. Otherwise the stored value must be `ok` at that revision
     * (`ConflictError` if not); the new revision is old + 1. `duplicates`/`newer` always throw before any write.
     */
    saveSettings(value: Omit<Settings, 'schema' | 'revision'>, expectedRevision: number | null): Promise<Settings> {
        return this.save(CATEGORY.settings, SettingsSchema, value, expectedRevision, () => this.readSettings());
    }

    /** Same rules as `saveSettings` (`legacy` does not exist for access). */
    saveAccess(value: Omit<Access, 'schema' | 'revision'>, expectedRevision: number | null): Promise<Access> {
        return this.save(CATEGORY.access, AccessSchema, value, expectedRevision, () => this.readAccess());
    }

    async listGuests(): Promise<GuestEntry[]> {
        const values = await this.kv.values(CATEGORY.guests);
        return values.map((v) => this.guestEntry(v.id, v.value));
    }

    async createGuest(g: GuestUser): Promise<GuestEntry> {
        const created = await this.kv.create(CATEGORY.guests, this.guestText(g));
        return this.guestEntry(created.id, created.value);
    }

    async updateGuest(valueId: number, g: GuestUser): Promise<GuestEntry> {
        const updated = await this.kv.update(CATEGORY.guests, valueId, this.guestText(g));
        return this.guestEntry(updated.id, updated.value);
    }

    /** Writes a guest's earlier stored text back exactly as it was. */
    async restoreGuest(valueId: number, raw: string): Promise<void> {
        await this.kv.update(CATEGORY.guests, valueId, raw);
    }

    deleteGuest(valueId: number): Promise<void> {
        return this.kv.delete(CATEGORY.guests, valueId);
    }

    /** The text a guest is stored as. */
    guestText(g: GuestUser): string {
        const parsed = GuestUserSchema.parse(g);
        return JSON.stringify({
            ...parsed,
            valid: { from: parsed.valid.from.toISOString(), to: parsed.valid.to === null ? null : parsed.valid.to.toISOString() },
        });
    }

    private guestEntry(valueId: number, raw: string): GuestEntry {
        const json = parseJson(raw);
        if (!json.ok) return { valueId, guest: null, issues: ['(value): not valid JSON'], raw };
        const parsed = GuestUserSchema.safeParse(json.value);
        if (!parsed.success) return { valueId, guest: null, issues: issuesOf(parsed.error), raw };
        return { valueId, guest: parsed.data, raw };
    }

    private async read<T>(category: string, schema: ZodType<T>, legacy?: ZodType<LegacySettings>): Promise<Read<T>> {
        const values = await this.kv.values(category);
        if (values.length === 0) return { state: 'missing' };
        const [first] = values;
        if (values.length > 1 || !first) return { state: 'duplicates', valueIds: values.map((v) => v.id) };
        const valueId = first.id;
        const json = parseJson(first.value);
        if (!json.ok) return { state: 'invalid', issues: ['(value): not valid JSON'], valueId };
        const raw = json.value;
        if (!isObject(raw)) return { state: 'invalid', issues: ['(value): not an object'], valueId };
        if (typeof raw.schema === 'number' && raw.schema > SCHEMA_VERSION) return { state: 'newer', schema: raw.schema };
        if (raw.schema === undefined && legacy) {
            const old = legacy.safeParse(raw);
            if (old.success) return { state: 'legacy', value: old.data, valueId };
            return { state: 'invalid', issues: issuesOf(old.error), valueId };
        }
        const parsed = schema.safeParse(raw);
        if (!parsed.success) return { state: 'invalid', issues: issuesOf(parsed.error), valueId };
        return { state: 'ok', value: parsed.data, valueId };
    }

    private async save<T extends { revision: number }>(
        category: string,
        schema: ZodType<T>,
        value: object,
        expectedRevision: number | null,
        read: () => Promise<Read<T>>,
    ): Promise<T> {
        const current = await read();
        if (current.state === 'duplicates' || current.state === 'newer') {
            throw new Error(`${category} cannot be saved: stored state is ${current.state}`);
        }
        let revision: number;
        let valueId: number | null = null;
        if (expectedRevision === null) {
            if (current.state === 'legacy' || current.state === 'invalid') valueId = current.valueId;
            else if (current.state !== 'missing') throw new ConflictError(`${category} exists already`);
            revision = 1;
        } else {
            if (current.state !== 'ok' || current.value.revision !== expectedRevision) {
                throw new ConflictError(`${category} is not at revision ${expectedRevision}`);
            }
            valueId = current.valueId;
            revision = expectedRevision + 1;
        }
        const next = schema.parse({ ...value, schema: SCHEMA_VERSION, revision });
        const json = JSON.stringify(next);
        if (valueId === null) await this.kv.create(category, json);
        else await this.kv.update(category, valueId, json);
        return next;
    }
}
