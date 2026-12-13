import { defineConfig } from "vitest/config";

// The live contract run against the ChurchTools test instance and ct-pass-store's backend sandbox (docs/testing.md,
// "The contract run"). Started by `npm run test:contract` (scripts/contract.sh), which reads the credentials into this
// process only. tests/contract/live/setup.ts aborts the run before any case when a prerequisite is missing.
export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/contract/live/**/*.live.test.ts"],
    globalSetup: ["tests/contract/live/setup.ts"],
    setupFiles: ["tests/contract/live/console-guard.ts"],
    passWithNoTests: false,
    // The files share the test instance; one at a time, calls sequential (ChurchTools' rate limiter).
    fileParallelism: false,
    sequence: { concurrent: false },
    testTimeout: 120_000,
    hookTimeout: 600_000,
    // No retries: a repeated write is never what a failed case needs.
    retry: 0
  }
});
