import { z } from "zod";
import { checkSnapshotAges, snapshotAgeFields } from "../../cache/snapshotAge.js";

/**
 * MODULE CONFIG SCHEMA
 */
export const CtGuestsConfigSchema = z.object({
  // Path to the SQLite cache file - must be non-empty string ending with .sqlite
  cachePath: z.string()
    .trim()
    .min(1, "cachePath must not be empty")
    .refine(
      (val) => val.endsWith(".sqlite"),
      "cachePath must end with .sqlite"
    ),

  ...snapshotAgeFields,

  // Whether VLAN assignment is manadatory - must be explicitly boolean
  vlansRequired: z.boolean(),

  // Allowed VLAN ids for the guests
  allowedVlans: z.array(
    z.number().int().nonnegative()
  ).default([]),

}).strict().superRefine((config, ctx) => {
  checkSnapshotAges(config, ctx);
  if (config.vlansRequired && config.allowedVlans.length === 0) {
    ctx.addIssue({
      code: "custom",
      path: ["vlansRequired"],
      message:
        "vlansRequired is true but allowedVlans is empty: no guest could ever log in. " +
        "Add VLANs to allowedVlans or set vlansRequired to false."
    });
  }
});

export type CtGuestsConfig = z.infer<typeof CtGuestsConfigSchema>;
