/**
 * The screenshots of the documentation, written to `docs/images/<name>-{desktop,phone}.png`: demo mode only (invented
 * data). Desktop pictures come from `chromium-desktop`, phone pictures from `chromium-phone`; other projects skip this
 * file. Opt-in: only with `RADIUS_SCREENSHOTS=1` (`npm run docs:screenshots`), so a normal browser test run never
 * rewrites `docs/images/`.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { openDemo, type Role } from './demo';

const IMAGES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'docs', 'images');
/** Invented examples shown instead of the randomly generated values. */
const EXAMPLE = { username: 'gast-m4t7x', password: 'Beispiel42!x' };

const kind = () => (test.info().project.name === 'chromium-phone' ? 'phone' : 'desktop');

test.beforeEach(() => {
    test.skip(process.env.RADIUS_SCREENSHOTS !== '1', 'screenshots only with RADIUS_SCREENSHOTS=1 (npm run docs:screenshots)');
    const project = test.info().project.name;
    test.skip(project !== 'chromium-desktop' && project !== 'chromium-phone', 'screenshots come from Chromium only');
});

async function shot(page: Page, name: string): Promise<void> {
    // The caret, focus rings and hover styles would make pictures differ between runs.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.mouse.move(0, 0);
    await page.screenshot({ path: path.join(IMAGES, `${name}-${kind()}.png`), fullPage: true, animations: 'disabled', caret: 'hide' });
}

async function open(page: Page, role: Role, route: string): Promise<void> {
    await openDemo(page, role, route);
}


test('guests: list, form, result', async ({ page }) => {
    await open(page, 'admin', 'guests');
    await expect(page.locator('[data-test=guest-card]').first()).toBeVisible();
    await shot(page, 'guests-list');

    await page.getByRole('button', { name: '+ Gast anlegen' }).click();
    await expect(page.locator('[data-test=save]')).toBeVisible();
    await page.locator('[data-test=permanent]').check();
    await page.locator('textarea').fill('Beamer Foyer');
    await page.locator('[data-test=confirm]').check();
    await shot(page, 'guest-form');

    await page.locator('[data-test=save]').click();
    await expect(page.locator('[data-test=credentials]')).toBeVisible();
    // The generated values are random: show invented ones (in the picture only).
    await page.evaluate((e) => {
        const set = (sel: string, text: string) => {
            const el = document.querySelector(sel);
            if (el) el.textContent = text;
        };
        set('[data-test=username]', e.username);
        set('[data-test=password]', e.password);
    }, EXAMPLE);
    await shot(page, 'guest-result');
});

test('settings and access', async ({ page }) => {
    await open(page, 'operator', 'settings');
    await expect(page.getByText('Zettel & Teilen').first()).toBeVisible();
    await shot(page, 'settings');
    await open(page, 'operator', 'settings/access');
    await expect(page.locator('main')).toContainText('WLAN-Admins');
    // The demo operator is also the operator: wait for the rights check and the API user's name.
    await expect(page.locator('[data-test=rights-check]')).toContainText('Alles wie vorgesehen');
    await expect(page.locator('[data-test=api-user]')).toContainText('Radius Server');
    await shot(page, 'access');
});

test('setup wizard', async ({ page }) => {
    await open(page, 'operator-setup', 'guests');
    const title = page.locator('[data-test=step-title]');
    await expect(title).toContainText('Kategorien');
    await shot(page, 'setup-categories');
    await page.locator('[data-test=categories-run]').click();
    await expect(title).toContainText('Admin-Gruppe');
    await shot(page, 'setup-admin-group');
    await page.locator('[data-test=suggestion-10] input').check();
    await page.locator('[data-test=group-submit]').click();
    await page.locator('[data-test=kind-new] input').check();
    await page.locator('[data-test=group-submit]').click();
    await page.locator('input[role=combobox]').fill('Radius');
    await page.getByRole('option').first().click();
    await page.locator('[data-test=api-user-submit]').click();
    await expect(title).toContainText('Gäste & VLANs & Zettel');
    await shot(page, 'setup-settings');
    await page.locator('[data-test=settings-submit]').click();
    await expect(title).toContainText('Fertig');
    await shot(page, 'setup-finish');
});
