import { RevisionConflictError, RevisionedValue, type KvBackend, type ParseResult, type ValueRead } from 'ct-utils';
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

/** What a one-value category holds; `legacy` occurs in settings only (a valid old value without `schema`). */
export type Read<T> = ValueRead<T, LegacySettings>;

export interface GuestEntry {
    valueId: number;
    guest: GuestUser | null;
    issues?: string[];
    raw: string;
}

/** The stored revision is not the expected one (or the category changed under the caller). */
export { RevisionConflictError as ConflictError };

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

/** A zod schema as the check ct-utils asks for. */
const parseWith =
    <T>(schema: ZodType<T>) =>
    (raw: unknown): ParseResult<T> => {
        const parsed = schema.safeParse(raw);
        return parsed.success ? { ok: true, value: parsed.data } : { ok: false, issues: issuesOf(parsed.error) };
    };

/** The one-value categories `settings` and `access` (revisioned, conflict-checked) and the many-value `guests`. */
export class RadiusStore {
    private readonly kv: KvBackend;
    private readonly settings: RevisionedValue<Settings, LegacySettings>;
    private readonly access: RevisionedValue<Access>;

    constructor(kv: KvBackend) {
        this.kv = kv;
        this.settings = new RevisionedValue(kv, CATEGORY.settings, { schemaVersion: SCHEMA_VERSION, parse: parseWith(SettingsSchema), parseLegacy: parseWith(LegacySettingsSchema) });
        this.access = new RevisionedValue(kv, CATEGORY.access, { schemaVersion: SCHEMA_VERSION, parse: parseWith(AccessSchema) });
    }

    readSettings(): Promise<Read<Settings>> {
        return this.settings.read();
    }

    readAccess(): Promise<Read<Access>> {
        return this.access.read();
    }

    /**
     * `expectedRevision === null`: create if missing, or overwrite a `legacy` or `invalid` value in place (same value
     * id, revision 1); an `ok` value throws `ConflictError`. Otherwise the stored value must be `ok` at that revision
     * (`ConflictError` if not); the new revision is old + 1. `duplicates`/`newer` always throw before any write.
     */
    saveSettings(value: Omit<Settings, 'schema' | 'revision'>, expectedRevision: number | null): Promise<Settings> {
        return this.settings.save(value, expectedRevision);
    }

    /** Same rules as `saveSettings` (`legacy` does not exist for access). */
    saveAccess(value: Omit<Access, 'schema' | 'revision'>, expectedRevision: number | null): Promise<Access> {
        return this.access.save(value, expectedRevision);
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
}
