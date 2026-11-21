import { z } from 'zod';

export const SCHEMA_VERSION = 1;

const positiveInt = z.number().int().positive();

/** Settings as stored before the rework: no `schema`, no `revision`. */
export const LegacySettingsSchema = z.object({
    allowedVlans: z.array(z.object({ id: z.number(), name: z.string() })),
    defaultVlan: z.number(),
    vlanRequired: z.boolean(),
    passwordLength: z.number().min(1),
    usernameLength: z.number().min(1),
    usernamePrefix: z.string().trim().nonempty(),
    guestSSID: z.string().trim().nonempty(),
    specialChars: z.string().optional(),
});

export const SettingsSchema = LegacySettingsSchema.extend({
    schema: z.literal(SCHEMA_VERSION),
    revision: z.number().int().min(0),
    slip: z
        .object({
            heading: z.string().optional(),
            subline: z.string().optional(),
            infoText: z.string().optional(),
        })
        .default({}),
});

export const AccessSchema = z.object({
    schema: z.literal(SCHEMA_VERSION),
    revision: z.number().int().min(0),
    groups: z.object({
        admins: z.object({ groupId: positiveInt }),
        guestManagers: z.object({ groupId: positiveInt }),
    }),
    apiUser: z.object({ personId: positiveInt }).optional(),
});

export type LegacySettings = z.infer<typeof LegacySettingsSchema>;
export type Settings = z.infer<typeof SettingsSchema>;
export type Access = z.infer<typeof AccessSchema>;

export { GuestUserSchema, type GuestUser } from '../../../typescript/src/core/modules/ct-guests/GuestUser';
