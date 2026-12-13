// Adapted from ct-pass-store extension/vite.config.ts
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vue from '@vitejs/plugin-vue';
import { defineConfig, type Plugin } from 'vite';

const root = fileURLToPath(new URL('.', import.meta.url));
const version = (JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { version: string }).version;

/** Refuses every build that isn't a production build: a release must never ship development code. */
function productionBuildsOnly(): Plugin {
    return {
        name: 'production-builds-only',
        configResolved(config) {
            if (config.command !== 'build') return;
            if (config.mode !== 'production' || !config.isProduction) {
                throw new Error(`only production builds are allowed: this one has mode "${config.mode}"; run \`npm run build\` without --mode`);
            }
        },
    };
}

export default defineConfig({
    base: '/ccm/ctradius/',
    plugins: [productionBuildsOnly(), vue()],
    define: { __APP_VERSION__: JSON.stringify(version) },
    resolve: { alias: { '@': path.join(root, 'src') } },
    // ct-extension-utils ships source; pre-bundled, the dev server would hold two copies of the useConfirm state.
    optimizeDeps: { exclude: ['ct-extension-utils'] },
});
