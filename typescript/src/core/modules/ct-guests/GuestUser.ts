import { z } from "zod";

/**
 * GUEST USER DATA SCHEMA
 * This defines the structure of each guest user in the extension data
 */
export const GuestUserSchema = z.object({
  username: z.string().trim().min(1, "Username must not be empty"),
  password: z.string().trim().min(1, "Password must not be empty"),
  valid: z.object({
    from: z.coerce.date(),
    // null = permanent guest; checked before coercion, which would turn null into 1970
    to: z.union([z.null(), z.coerce.date()]),
  }),
  // ChurchTools may send null for "no VLAN"; that means the same as a missing value
  assignedVlan: z.preprocess(
    (value) => (value === null ? undefined : value),
    z.number().int().nonnegative("VLAN must be non-negative").optional()
  ),
  comment: z.string().optional(),
});

export type GuestUser = z.infer<typeof GuestUserSchema>;