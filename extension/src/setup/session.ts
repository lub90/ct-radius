// Adapted from ct-pass-store extension/src/setup/session.ts (no secrets: no backend, OAuth or service user)
/**
 * The wizard session: what the setup knows only in memory, between a page and the step that writes it. A reload drops
 * it; the planner then reads ChurchTools again and repeats what is missing. Never put into any storage.
 */
import type { Settings } from '@/model/schemas';

export interface CreatedObject {
    type: 'category' | 'group';
    name: string;
    id: number;
}

/** A group that may hold rights after a stopped change: a new one not used afterwards, or an old one not revoked yet. */
export interface LeftoverGroup {
    id: number;
    name: string;
}

/** The settings of step 6, written by step 7 (with `schema`, last). */
export type SettingsInput = Omit<Settings, 'schema' | 'revision'>;

/**
 * Step 6's values with the base they were loaded from: `expected` is the loaded revision of an `ok` value, `null` for a
 * missing, legacy or invalid one. Step 7 saves with exactly this, so a change made in between is never overwritten.
 */
export interface SettingsDraft {
    values: SettingsInput;
    expected: number | null;
}

export interface SetupSession {
    /** Everything the setup created, listed below the page; a retry reuses a group from here by its name. */
    created: CreatedObject[];
    /** Named in step 7, except the groups that are stored by then. */
    leftovers: LeftoverGroup[];
    /** Steps 3 to 5 confirmed in this run: each is shown once per run, prefilled with what is stored. */
    confirmed: { admins?: boolean; managers?: boolean; apiUser?: boolean };
    /** Step 3's group until step 4 writes `access` with both groups. */
    admins?: { groupId: number };
    /** Step 6's values; step 7 writes them. */
    settings?: SettingsDraft;
}

export const newSession = (): SetupSession => ({ created: [], leftovers: [], confirmed: {} });

export const findCreated = (session: SetupSession, type: CreatedObject['type'], name: string): CreatedObject | undefined =>
    session.created.find((object) => object.type === type && object.name === name);
