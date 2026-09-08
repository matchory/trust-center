import { expect, test } from './fixtures';
import { signInAsAdmin } from '../helpers/admin';

/**
 * A no-JS operator must still get a table. `DataTable` renders through
 * TanStack from phase 1, and TanStack is a client library — so the property
 * that matters is that the row model is built during SSR and lands in the
 * server HTML, not that it appears after hydration (spec §5.1).
 *
 * `javaScriptEnabled` is a context option, so this lives in its own describe
 * block with its own `test.use`.
 */
test.describe('with JavaScript disabled', () => {
	test.use({ javaScriptEnabled: false });

	test('a list page still renders its rows', async ({ page }) => {
		await signInAsAdmin(page);

		// The audit log rather than a content list: the e2e database is minted
		// empty per run, so every other list page can legitimately be empty here
		// and its empty-state `<tr>` would satisfy a row assertion without a row
		// model ever having run. Signing in is itself an audited event, so this
		// page has rows by construction.
		await page.goto('/en/admin/audit');

		// The header proves the table rendered; a keyed row test id proves the
		// row model did, and that it is a data row rather than the empty state.
		await expect(page.getByRole('columnheader').first()).toBeVisible();
		await expect(page.getByTestId(/^audit-[0-9a-f-]{36}$/).first()).toBeVisible();
	});
});
