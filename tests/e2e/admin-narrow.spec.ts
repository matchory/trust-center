import { expect, test } from './fixtures';
import { gotoAdmin, signInAsAdmin } from '../helpers/admin';

// Every console list at a phone's width (390px): a table wider than the screen
// scrolls inside its own card, and the page itself never scrolls sideways,
// which cut off the status column of the controls list. Run in the shared
// database, so the lists hold whatever the suite has made by then: with rows
// or empty, the page must fit.
const LISTS = [
	'/de/admin',
	'/de/admin/requests',
	'/de/admin/grants',
	'/de/admin/rules',
	'/de/admin/requesters',
	'/de/admin/labels',
	'/de/admin/facts',
	'/de/admin/api-clients',
	'/de/admin/agents',
	'/de/admin/insights',
	'/de/admin/audit',
	'/de/admin/settings/integrations',
	'/de/admin/controls',
	'/de/admin/certifications',
	'/de/admin/posture',
	'/de/admin/subprocessors',
	'/de/admin/faq',
	'/de/admin/updates',
	'/de/admin/documents',
	'/de/admin/agreements',
	'/de/admin/groups'
];

test('no console list makes the page scroll sideways at 390px', async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await signInAsAdmin(page);

	for (const path of LISTS) {
		await gotoAdmin(page, path);
		await expect(page.locator('main h1').first(), path).toBeVisible();
		const overflow = await page.evaluate(
			() => document.documentElement.scrollWidth - document.documentElement.clientWidth
		);
		expect(overflow, `${path} scrolls sideways by ${overflow}px`).toBeLessThanOrEqual(0);
	}
});

test('the controls header puts its buttons on a row of their own, aligned with the title', async ({
	page
}) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/controls');

	const title = await page.locator('main h1').first().boundingBox();
	const button = await page
		.locator('main header')
		.first()
		.getByRole('link', { name: 'Maßnahmengruppen' })
		.boundingBox();
	expect(title && button, 'title and button are laid out').toBeTruthy();
	expect(Math.abs(button!.x - title!.x)).toBeLessThanOrEqual(1);
	expect(button!.y).toBeGreaterThan(title!.y);
});
