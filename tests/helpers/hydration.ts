import type { Page } from '@playwright/test';

/**
 * Hydration rewrites input values, so a field filled earlier silently submits the server's value.
 * It runs in the entry module, so `networkidle` means it is done.
 */
export async function awaitHydration(page: Page) {
	await page.waitForLoadState('networkidle');
}

/** Opens a page whose scripts wait until the returned function is called. */
export async function gotoBeforeScripts(page: Page, path: string) {
	let release = () => {};
	const released = new Promise<void>((resolve) => (release = resolve));
	await page.route(/\/_app\/.*\.js/, async (route) => {
		await released;
		await route.continue();
	});
	await page.goto(path, { waitUntil: 'commit' });
	return async () => {
		release();
		await awaitHydration(page);
	};
}
