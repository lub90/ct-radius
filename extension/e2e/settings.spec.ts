import { expect, test } from '@playwright/test';
import { areaNav, openDemo } from './demo';

test('manager: no settings navigation, the settings route shows the missing-rights banner', async ({ page }) => {
    await openDemo(page, 'manager');
    const nav = areaNav(page);
    await expect(nav).toContainText('WLAN-Gäste');
    await expect(nav).not.toContainText('Einstellungen');
    await page.goto('settings?role=manager');
    await expect(page.getByText('Dafür fehlen dir die Rechte.')).toBeVisible();
});

test('admin: settings overview with its sub pages', async ({ page }) => {
    await openDemo(page, 'admin', 'settings');
    await expect(areaNav(page)).toContainText('Einstellungen');
    await expect(page.getByText('Zettel & Teilen').first()).toBeVisible();
});

test('plain admin: access page without operator actions', async ({ page }) => {
    await openDemo(page, 'admin', 'settings/access');
    const main = page.locator('main');
    await expect(main).toContainText('Die Rechteprüfung kann nur ein ChurchTools-Admin ausführen.');
    for (const name of ['Gruppe ändern', 'Reparieren', 'Recht entziehen']) {
        await expect(main.getByRole('button', { name })).toHaveCount(0);
    }
});
