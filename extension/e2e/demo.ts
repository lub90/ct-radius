/**
 * Helpers for the browser tests: they run against the demo mode of `npm run dev` only (invented data of
 * `src/dev/demo-data.ts`, in-memory fake ChurchTools). Every test gets a fresh browser context, so a fresh demo state.
 */
import { expect, type Locator, type Page } from '@playwright/test';

export type Role = 'admin' | 'manager' | 'operator' | 'operator-setup';

/** Opens `path` (relative to `/ccm/ctradius/`) as `role` and waits for the frame. */
export async function openDemo(page: Page, role: Role, path = 'guests'): Promise<void> {
    await page.goto(`${path}?role=${role}`);
    await expect(page.locator('main')).toBeVisible();
}

/** Takes the share menu and the clipboard away, so the page shows the manual text (the fallback). */
export async function withoutShare(page: Page): Promise<void> {
    await page.addInitScript(() => {
        Object.defineProperty(navigator, 'share', { value: undefined, configurable: true });
        Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
    });
}

/** No horizontal scrolling: the page is never wider than the window. */
export async function expectNoHorizontalScroll(page: Page, where: string): Promise<void> {
    const { scrollWidth, innerWidth } = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
    }));
    expect(scrollWidth, `${where}: scrollWidth ${scrollWidth} > innerWidth ${innerWidth}`).toBeLessThanOrEqual(innerWidth);
}

/** The area navigation: the sidebar on a desktop; on a phone it opens with the menu button first. */
export async function openAreaNav(page: Page): Promise<Locator> {
    const nav = page.locator('nav[aria-label=Bereiche]');
    const menu = page.locator('button.ceu-frame__menu');
    if (await menu.isVisible()) await menu.click();
    await expect(nav).toBeVisible();
    return nav;
}
