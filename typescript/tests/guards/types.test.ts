// Types the lint rule can't see: an implicit `any` (e.g. from require()) passes no-explicit-any.
import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import path from "node:path";

const tsDir = path.resolve(__dirname, "..", "..");

describe("types", () => {
  it("ChurchToolsClientType is the typed ct-utils client, not any", () => {
    const r = spawnSync(
      path.join(tsDir, "node_modules", ".bin", "tsc"),
      ["--noEmit", "--strict", "--skipLibCheck", "--module", "nodenext", "--target", "esnext", "--types", "node",
        path.join(tsDir, "tests", "types", "churchtoolsClientType.probe.ts")],
      { cwd: tsDir, encoding: "utf8" }
    );
    expect(r.stdout + r.stderr, "tsc output").toBe("");
    expect(r.status).toBe(0);
  }, 60_000);
});
