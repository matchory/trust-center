import { expect, test } from './fixtures';
import { gotoAdmin, signInAsAdmin } from '../helpers/admin';

// Named to sort first: these lists are empty only on the freshly provisioned database.

const EMPTY_LISTS = [
	{ path: '/de/admin/requests', testId: 'requests-empty', title: 'Noch keine Anfragen' },
	{ path: '/de/admin/grants', testId: 'grants-empty', title: 'Noch keine Freigaben' },
	{ path: '/de/admin/rules', testId: 'rules-empty', title: 'Noch keine Zugangsregeln' },
	{ path: '/de/admin/requesters', testId: 'requesters-empty', title: 'Noch keine Anfragenden' },
	{
		path: '/de/admin/audit?action=nothing.matches.this',
		testId: 'audit-no-matches',
		title: 'Keine passenden Ereignisse'
	}
];

test('the overview with no request yet shows the empty queue and a neutral tile', async ({
	page
}) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin');

	await expect(page.getByTestId('overview-requests-empty')).toContainText('Noch keine Anfragen');
	await expect(page.getByTestId('overview-tile-waiting')).toHaveAttribute('data-tone', 'neutral');
	await expect(page.getByTestId('overview-tile-waiting')).toContainText('0');
});

test('every empty list says what it is for, with no table', async ({ page }) => {
	await signInAsAdmin(page);

	for (const list of EMPTY_LISTS) {
		await gotoAdmin(page, list.path);
		// The state first, so the absence below is read from the rendered page.
		await expect(page.getByTestId(list.testId), list.path).toContainText(list.title);
		await expect(page.locator('table'), list.path).toHaveCount(0);
	}
});
