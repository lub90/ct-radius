import { expect, test } from '@playwright/test';
import { openDemo } from './demo';

test('operator walks the wizard to Fertig', async ({ page }) => {
    await openDemo(page, 'operator-setup');
    const title = page.locator('[data-test=step-title]');

    await expect(title).toContainText('Kategorien');
    await page.locator('[data-test=categories-run]').click();

    await expect(title).toContainText('Admin-Gruppe');
    await page.locator('[data-test=suggestion-10] input').check();
    await page.locator('[data-test=group-submit]').click();

    await expect(title).toContainText('WLAN-Verwalter-Gruppe');
    await page.locator('[data-test=kind-new] input').check();
    await page.locator('[data-test=group-submit]').click();

    await expect(title).toContainText('API-Nutzer');
    await page.locator('input[role=combobox]').fill('Radius');
    await page.getByRole('option').first().click();
    await page.locator('[data-test=api-user-submit]').click();

    await expect(title).toContainText('Gäste & VLANs & Zettel');
    await expect(page.locator('[data-test=prefix]')).toHaveValue('gast-');
    await page.locator('[data-test=settings-submit]').click();

    await expect(title).toContainText('Fertig');
    await page.locator('[data-test=finish]').click();
    // One dialog per recipient: both groups and the API user.
    for (let i = 1; i <= 3; i++) {
        await expect(page.getByRole('alertdialog')).toContainText(`(${i} von 3)`);
        await page.locator('[role=alertdialog] [data-confirm]').click();
    }
    await expect(page.locator('[data-test=finished]')).toBeVisible();
    await page.locator('[data-test=to-guests]').click();
    await expect(page.locator('[data-test=guest-card]').filter({ hasText: 'gast-k7m2p' })).toBeVisible();
});
