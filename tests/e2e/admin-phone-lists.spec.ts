import { expect, test } from './fixtures';
import { gotoAdmin, signInAsAdmin } from '../helpers/admin';

// Below 640px both shared tables stack each row, so no list scrolls sideways
// inside its box. German, whose words are the longer ones.
const LISTS = [
	'requests',
	'grants',
	'rules',
	'groups',
	'agreements',
	'requesters',
	'documents',
	'controls',
	'certifications',
	'posture',
	'subprocessors',
	'faq',
	'updates',
	'labels',
	'facts',
	'api-clients',
	'audit'
];

test.use({ viewport: { width: 390, height: 844 } });

test('no console list scrolls sideways on a phone', async ({ page }) => {
	test.setTimeout(120_000);
	await signInAsAdmin(page);
	let measured = 0;
	for (const list of LISTS) {
		await gotoAdmin(page, `/de/admin/${list}`);
		await expect(page.getByRole('heading', { level: 1 }), list).toBeVisible();
		const tables = await page.locator('main table').evaluateAll((all) =>
			all.map((table) => {
				const box = table.parentElement!;
				return box.scrollWidth - box.clientWidth;
			})
		);
		for (const over of tables) expect(over, list).toBeLessThanOrEqual(0);
		measured += tables.length;
	}
	// The audit log always has rows: signing in writes one.
	expect(measured).toBeGreaterThan(0);
});

test('a stacked row says which column each value is from', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin/audit');
	const cell = page.locator('main tbody td[data-label="By"]').first();
	await expect(cell).toBeVisible();
	expect(await cell.evaluate((el) => getComputedStyle(el, '::before').content)).toBe('"By"');
});
