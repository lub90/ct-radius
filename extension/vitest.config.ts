// Adapted from ct-pass-store extension/vitest.config.ts
import { defineConfig } from 'vitest/config';
import vue from '@vitejs/plugin-vue';
import { fileURLToPath } from 'node:url';

export default defineConfig({
    plugins: [vue()],
    define: { __APP_VERSION__: JSON.stringify('test') },
    resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
    test: {
        environment: 'jsdom',
        env: { TZ: 'Europe/Berlin' },
        // ct-extension-utils ships .vue/.ts source: Vitest has to transform it, not load it as an external.
        server: { deps: { inline: ['ct-extension-utils'] } },
        include: ['tests/**/*.test.ts'],
        // The live contract run (vitest.contract.config.ts, `npm run test:contract`) never runs here.
        exclude: ['tests/contract/**', '**/node_modules/**'],
        passWithNoTests: false,
    },
});
