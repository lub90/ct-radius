import { expect, test } from '@playwright/test';
import { openDemo } from './demo';

test('printing the slip shows the slip, also when window.print returns at once (phones)', async ({ page }) => {
    // Android Chrome and iOS Safari don't block in window.print(): the slip must stay until `afterprint`.
    await page.addInitScript(() => {
        window.print = () => {};
    });
    await openDemo(page, 'admin', 'guests/new');
    await page.locator('[data-test=save]').click();
    await expect(page.locator('[data-test=credentials]')).toBeVisible();
    const username = (await page.locator('[data-test=username]').innerText()).trim();

    await page.locator('[data-test=print]').click();
    await page.emulateMedia({ media: 'print' });
    const slip = page.locator('[data-test=print-slip]');
    await expect(slip).toBeVisible();
    await expect(slip).toContainText(username);
    await expect(page.locator('main')).toBeHidden();

    await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
    await expect(slip).toHaveCount(0);
});

test('printing the page without the button still prints the page', async ({ page }) => {
    await openDemo(page, 'admin');
    await page.emulateMedia({ media: 'print' });
    await expect(page.locator('main')).toBeVisible();
    await expect(page.locator('[data-test=guest-card]').filter({ hasText: 'gast-k7m2p' })).toBeVisible();
});
