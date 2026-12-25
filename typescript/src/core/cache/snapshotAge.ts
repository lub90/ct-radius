import { z } from "zod";

/** The age settings that ct-groups and ct-guests share: spread into their schemas, checked by `checkSnapshotAges`. */
export const snapshotAgeFields = {
  // a snapshot older than this triggers a refresh on the next login
  maxSnapshotAgeSeconds: z.number().int().nonnegative().default(3600),

  // a login that can't refresh a snapshot older than this is rejected (default: see rejectAfterMs)
  rejectAfterSnapshotAgeSeconds: z.number().int().positive().optional()
};

interface SnapshotAges {
  maxSnapshotAgeSeconds: number;
  rejectAfterSnapshotAgeSeconds?: number | undefined;
}

export const DEFAULT_REJECT_AFTER_SECONDS = 86_400;

export function checkSnapshotAges(config: SnapshotAges, ctx: z.RefinementCtx): void {
  const limit = config.rejectAfterSnapshotAgeSeconds;
  if (limit !== undefined && limit < config.maxSnapshotAgeSeconds) {
    ctx.addIssue({
      code: "custom",
      path: ["rejectAfterSnapshotAgeSeconds"],
      message: `must not be below maxSnapshotAgeSeconds (${config.maxSnapshotAgeSeconds})`
    });
  }
}

/** The age past which a list is refused: the setting, else 24 hours or a larger maxSnapshotAgeSeconds (older configs). */
export function rejectAfterMs(config: SnapshotAges): number {
  const seconds = config.rejectAfterSnapshotAgeSeconds ?? Math.max(DEFAULT_REJECT_AFTER_SECONDS, config.maxSnapshotAgeSeconds);
  return seconds * 1000;
}
