import { describe, expect, it } from "vitest";
import { rejectAfterMs } from "../../../src/core/cache/snapshotAge.js";
import { CtGroupsConfigSchema } from "../../../src/core/modules/ct-groups/CtGroupsConfigSchema.js";
import { CtGuestsConfigSchema } from "../../../src/core/modules/ct-guests/CtGuestsConfigSchema.js";
import groups from "../modules/ct-groups/fixtures/valid_configs/ctgroups_valid_basic.json";

const modules = [
  { name: "ct-guests", schema: CtGuestsConfigSchema, config: { cachePath: "/c/g.sqlite", vlansRequired: false } },
  { name: "ct-groups", schema: CtGroupsConfigSchema, config: (groups as any)["ct-groups"] ?? groups }
] as const;

describe.each(modules)("$name: rejectAfterSnapshotAgeSeconds", ({ schema, config }) => {
  const parse = (extra: object) => schema.safeParse({ ...config, ...extra });
  const limit = (extra: object) => rejectAfterMs(parse(extra).data!);

  it("is 24 hours by default", () => expect(limit({})).toBe(86_400_000));
  it("can be set", () => expect(limit({ rejectAfterSnapshotAgeSeconds: 7200 })).toBe(7_200_000));
  it("may equal maxSnapshotAgeSeconds", () =>
    expect(limit({ maxSnapshotAgeSeconds: 7200, rejectAfterSnapshotAgeSeconds: 7200 })).toBe(7_200_000));
  it("follows a larger maxSnapshotAgeSeconds when it is not set", () =>
    expect(limit({ maxSnapshotAgeSeconds: 172_800 })).toBe(172_800_000));

  it.each([{ rejectAfterSnapshotAgeSeconds: 3599 }, { maxSnapshotAgeSeconds: 100, rejectAfterSnapshotAgeSeconds: 99 }])(
    "refuses a limit below maxSnapshotAgeSeconds (%o)",
    (extra) => {
      const result = parse(extra);
      expect(result.success).toBe(false);
      expect(result.error!.issues).toEqual([expect.objectContaining({ path: ["rejectAfterSnapshotAgeSeconds"] })]);
    }
  );
  it.each([0, -1, 1.5, "7200", null])("refuses %j", (value) =>
    expect(parse({ maxSnapshotAgeSeconds: 0, rejectAfterSnapshotAgeSeconds: value }).success).toBe(false));
});
