import { expect, test } from './fixtures';
import { gotoAdmin, signInAsAdmin } from '../helpers/admin';

// Serial: other specs' rows, such as pending actions, bring filled buttons of their own.

test('no admin screen shows two filled buttons', async ({ page }) => {
	// Read from the nav: importing `ADMIN_SECTIONS` pulls in raw `.svelte` icons Node cannot load.
	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin');

	const paths = await page
		.getByTestId(/^admin-nav-/)
		.evaluateAll((nodes) =>
			nodes.map((node) => node.getAttribute('href')).filter((href): href is string => href !== null)
		);

	// A walk over an empty list would pass.
	expect(paths.length).toBeGreaterThan(15);

	for (const path of paths) {
		await gotoAdmin(page, path);

		const filled = await page.locator('[data-variant="primary"]').count();
		expect(filled, `${path} shows ${filled} filled buttons`).toBeLessThanOrEqual(1);
	}
});
