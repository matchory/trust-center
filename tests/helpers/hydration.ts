import type { Page } from '@playwright/test';

/**
 * Hydration rewrites input values, so a field filled earlier silently submits the server's value.
 * It runs in the entry module, so `networkidle` means it is done.
 */
export async function awaitHydration(page: Page) {
	await page.waitForLoadState('networkidle');
}
