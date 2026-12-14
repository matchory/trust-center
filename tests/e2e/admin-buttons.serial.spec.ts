import { expect, test } from './fixtures';
import { gotoAdmin, signInAsAdmin } from '../helpers/admin';

// Serial, not an `app` spec: the walk counts what every console page shows, and
// other files' rows show up on those pages while they run. A pending action
// carries its own filled Confirm button and an admin sees everyone's, so two
// pending at once from `admin-agents` and `contributor` failed this as
// "/en/admin/agents shows 2 filled buttons", a finding about the other files'
// timing rather than the page. On the freshly minted database before `app`
// runs, the walk sees the console's own layout. It writes no portal content,
// so sorting ahead of `portal-00-empty` leaves that spec's empty portal empty.

test('no admin screen shows two filled buttons', async ({ page }) => {
	// A10, as an assertion rather than a guideline (spec §11): "only one filled
	// button per page; if a page seems to need two, the second is secondary".
	//
	// The routes come from the rendered nav rather than from `ADMIN_SECTIONS`:
	// importing the registry into a Playwright spec drags in `@lucide/svelte`,
	// whose icon barrel is raw `.svelte` that Node refuses to load. Reading the
	// nav is better anyway — it walks what the console actually offers this
	// role, and a section added later is covered without anybody remembering
	// this file.
	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin');

	const paths = await page
		.getByTestId(/^admin-nav-/)
		.evaluateAll((nodes) =>
			nodes.map((node) => node.getAttribute('href')).filter((href): href is string => href !== null)
		);

	// The nav is the twenty-two entries of §7.1; a walk over an empty list
	// would pass without visiting anything.
	expect(paths.length).toBeGreaterThan(15);

	for (const path of paths) {
		await gotoAdmin(page, path);

		// Counted rather than asserted absent, so a failure names the number and
		// the route it found it on.
		const filled = await page.locator('[data-variant="primary"]').count();
		expect(filled, `${path} shows ${filled} filled buttons`).toBeLessThanOrEqual(1);
	}
});
