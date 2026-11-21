import { expect, test } from '@playwright/test';
import { expectNoHorizontalScroll, openDemo, withoutShare } from './demo';

test('list shows the valid demo guests; filter shows the expired one', async ({ page }) => {
    await openDemo(page, 'admin');
    const cards = page.locator('[data-test=guest-card]');
    await expect(cards.filter({ hasText: 'gast-k7m2p' })).toContainText('Aktiv bis');
    await expect(cards.filter({ hasText: 'gast-beamer-saal' })).toContainText('Dauerzugang');
    await expect(cards.filter({ hasText: 'gast-semester' })).toHaveCount(1);
    await expect(cards.filter({ hasText: 'gast-q3x9a' })).toContainText('Ab ');
    await expect(cards.filter({ hasText: 'gast-z1b4c' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Abgelaufen' }).click();
    await expect(cards.filter({ hasText: 'gast-z1b4c' })).toContainText('Abgelaufen am');
});

test('create a permanent guest, see the result and the share fallback text', async ({ page }) => {
    await withoutShare(page);
    await openDemo(page, 'admin', 'guests/new');
    await page.locator('[data-test=permanent]').check();
    await page.locator('textarea').fill('Foyer-Display');
    await page.locator('[data-test=confirm]').check();
    await page.locator('[data-test=save]').click();

    await expect(page.locator('[data-test=credentials]')).toBeVisible();
    await expect(page.locator('[data-test=ssid]')).toHaveText('Gemeinde-WLAN');
    const username = (await page.locator('[data-test=username]').innerText()).trim();
    expect(username).toMatch(/^gast-/);

    await page.locator('[data-test=copy]').click();
    const manual = page.locator('[data-test=manual-text]');
    await expect(manual).toBeVisible();
    await expect(manual).toHaveValue(new RegExp(`Benutzername: ${username}`));
    await expect(manual).toHaveValue(/Netzwerk: Gemeinde-WLAN/);

    await page.getByRole('button', { name: 'Zur Gästeliste' }).click();
    await expect(page.locator('[data-test=guest-card]').filter({ hasText: username })).toContainText('Dauerzugang');
});

test('phone and desktop: no horizontal scroll on the main pages', async ({ page }) => {
    for (const path of ['guests', 'guests/new', 'settings', 'settings/access', 'about']) {
        await openDemo(page, 'admin', path);
        await expectNoHorizontalScroll(page, path);
    }
});
