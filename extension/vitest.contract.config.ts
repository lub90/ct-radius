// Adapted from ct-pass-store extension/vitest.contract.config.ts
import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

// The live contract run against the ChurchTools test instance "jeremia" (tests/contract/setup.contract.test.ts).
// Started by `npm run test:contract` (scripts/contract.sh), which reads the credentials into this process only.
export default defineConfig({
    define: { __APP_VERSION__: JSON.stringify('contract') },
    resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
    test: {
        environment: 'node',
        env: { TZ: 'Europe/Berlin' },
        include: ['tests/contract/**/*.contract.test.ts'],
        passWithNoTests: false,
        // One instance, one run: files and cases one at a time (ChurchTools' rate limiter, shared rights).
        fileParallelism: false,
        sequence: { concurrent: false },
        // Generous: every ChurchTools call may wait out a 429 (60–90 s, three times).
        testTimeout: 1_200_000,
        hookTimeout: 3_600_000,
        // No retries: a repeated write is never what a failed case needs.
        retry: 0,
    },
});
