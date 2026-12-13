import { describe, expect, it } from 'vitest';
import { allowedSpecialChars } from '@/guests/guestRules';
import { AccessSchema, GuestUserSchema, LegacySettingsSchema, SettingsSchema } from '@/model/schemas';

/** A settings value as ct-radius wrote it before the rework (fields of f055c96). */
export const LEGACY = {
    allowedVlans: [{ id: 0, name: 'guest' }],
    defaultVlan: 0,
    vlanRequired: false,
    passwordLength: 8,
    usernameLength: 6,
    usernamePrefix: 'g-',
    guestSSID: 'guest',
};

describe('LegacySettingsSchema', () => {
    it('accepts today\'s value and keeps the optional specialChars', () => {
        expect(LegacySettingsSchema.parse(LEGACY).specialChars).toBeUndefined();
        const parsed = LegacySettingsSchema.parse({ ...LEGACY, specialChars: '!?' });
        expect(parsed.specialChars).toBe('!?');
        expect(allowedSpecialChars(parsed)).toBe('!?');
    });
    it('rejects empty prefix/SSID and lengths below 1', () => {
        expect(LegacySettingsSchema.safeParse({ ...LEGACY, usernamePrefix: ' ' }).success).toBe(false);
        expect(LegacySettingsSchema.safeParse({ ...LEGACY, guestSSID: '' }).success).toBe(false);
        expect(LegacySettingsSchema.safeParse({ ...LEGACY, passwordLength: 0 }).success).toBe(false);
        expect(LegacySettingsSchema.safeParse({ ...LEGACY, usernameLength: 0 }).success).toBe(false);
    });
});

describe('SettingsSchema', () => {
    it('adds schema, revision and a slip that defaults to {}', () => {
        const parsed = SettingsSchema.parse({ ...LEGACY, specialChars: '!?', schema: 1, revision: 0 });
        expect(parsed.slip).toEqual({});
        expect(parsed.specialChars).toBe('!?');
    });
    it('keeps slip texts and refuses another schema or a bad revision', () => {
        const slip = { heading: 'H', subline: 'S', infoText: 'I' };
        expect(SettingsSchema.parse({ ...LEGACY, schema: 1, revision: 3, slip }).slip).toEqual(slip);
        expect(SettingsSchema.safeParse({ ...LEGACY, schema: 2, revision: 0 }).success).toBe(false);
        expect(SettingsSchema.safeParse({ ...LEGACY, schema: 1, revision: -1 }).success).toBe(false);
        expect(SettingsSchema.safeParse({ ...LEGACY, schema: 1, revision: 1.5 }).success).toBe(false);
        expect(SettingsSchema.safeParse(LEGACY).success).toBe(false);
    });
});

describe('AccessSchema', () => {
    const access = { schema: 1, revision: 0, groups: { admins: { groupId: 1 }, guestManagers: { groupId: 2 } } };
    it('accepts groups with and without apiUser', () => {
        expect(AccessSchema.parse(access).apiUser).toBeUndefined();
        expect(AccessSchema.parse({ ...access, apiUser: { personId: 7 } }).apiUser).toEqual({ personId: 7 });
    });
    it('needs positive integer ids', () => {
        expect(AccessSchema.safeParse({ ...access, groups: { ...access.groups, admins: { groupId: 0 } } }).success).toBe(false);
        expect(AccessSchema.safeParse({ ...access, apiUser: { personId: 1.5 } }).success).toBe(false);
        expect(AccessSchema.safeParse({ ...access, groups: { admins: { groupId: 1 } } }).success).toBe(false);
    });
});

describe('GuestUserSchema (re-export)', () => {
    it('allows a permanent guest (valid.to null)', () => {
        const g = GuestUserSchema.parse({ username: 'g-a', password: 'x', valid: { from: '2026-01-01T00:00:00.000Z', to: null } });
        expect(g.valid.to).toBeNull();
    });
});
