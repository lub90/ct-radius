// Adapted from ct-pass-store extension/playwright.config.ts
/**
 * Browser tests: the demo mode of `npm run dev` (invented data, no request leaves the browser) in Chromium, at desktop
 * width and at 375 px with touch. Run by hand with `npm run test:browser`; not part of `npm run check`, since it
 * needs the Playwright browser (`npx playwright install chromium`).
 */
import { execFileSync } from 'node:child_process';
import { defineConfig, devices, type Project } from '@playwright/test';

/** A free port for the dev server, chosen once by the runner and handed to its workers through the environment. */
function freePort(): string {
    const script =
        "const s=require('node:net').createServer();s.listen(0,'127.0.0.1',()=>{process.stdout.write(String(s.address().port));s.close()})";
    return execFileSync(process.execPath, ['-e', script], { encoding: 'utf8' }).trim();
}
process.env.RADIUS_E2E_PORT ??= freePort();
const port = process.env.RADIUS_E2E_PORT;
/** Each run writes its artifacts into its own folder: Playwright empties the output folder when a run starts. */
process.env.RADIUS_E2E_RUN ??= `run-${new Date().toISOString().replace(/[:.]/g, '-')}-${process.pid}`;
const origin = `http://127.0.0.1:${port}`;

const chromium = { channel: 'chromium', permissions: ['clipboard-read', 'clipboard-write'] };

const projects: Project[] = [
    { name: 'chromium-desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 }, ...chromium } },
    // 375 px like a small phone, with touch.
    { name: 'chromium-phone', use: { ...devices['Desktop Chrome'], viewport: { width: 375, height: 740 }, hasTouch: true, ...chromium } },
];

export default defineConfig({
    testDir: './e2e',
    outputDir: `./test-results/${process.env.RADIUS_E2E_RUN}`,
    fullyParallel: true,
    forbidOnly: !!process.env.CI,
    retries: 0,
    reporter: [['list']],
    timeout: 30_000,
    use: {
        baseURL: `${origin}/ccm/ctradius/`,
        locale: 'de-DE',
        timezoneId: 'Europe/Berlin',
        colorScheme: 'light',
        trace: 'retain-on-failure',
    },
    projects,
    webServer: {
        // Demo mode (the default of `npm run dev`); never `--mode real`.
        command: `npm run dev -- --host 127.0.0.1 --port ${port} --strictPort`,
        url: `${origin}/ccm/ctradius/`,
        reuseExistingServer: false,
        timeout: 60_000,
        stdout: 'ignore',
        stderr: 'pipe',
    },
});
