import { expect, type Page } from '@playwright/test';

const scriptless = new WeakSet<Page>();

/** A page that runs no script never hydrates, and has nothing to wait for. */
export function markScriptless(page: Page) {
	scriptless.add(page);
}

/**
 * Hydration rewrites input values, so a field filled earlier silently submits the server's value.
 * The root layout marks the document when its mount, the last of a page load, has run. Not
 * `networkidle`, which is the same moment and then half a second of silence, on every page.
 */
export async function awaitHydration(page: Page) {
	if (scriptless.has(page)) {
		await page.waitForLoadState('load');
		return;
	}
	await page.locator('html[data-hydrated]').waitFor({ state: 'attached' });
}

/** Charts are drawn some time after hydration, once their library has arrived. */
export async function awaitCharts(page: Page) {
	await expect(page.getByTestId('chart-placeholder')).toHaveCount(0);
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
