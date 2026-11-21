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

/** The settings of step 6, written by step 7 (with `schema`, last). */
export type SettingsInput = Omit<Settings, 'schema' | 'revision'>;

export interface SetupSession {
    /** Everything the setup created, listed below the page; a retry reuses a group from here by its name. */
    created: CreatedObject[];
    /** Step 3's group while `access` doesn't exist yet (`access` is written once both groups exist, after step 4). */
    admins?: { groupId: number };
    /** Step 6's values; step 7 writes them. */
    settings?: SettingsInput;
}

export const newSession = (): SetupSession => ({ created: [] });

export const findCreated = (session: SetupSession, type: CreatedObject['type'], name: string): CreatedObject | undefined =>
    session.created.find((object) => object.type === type && object.name === name);
