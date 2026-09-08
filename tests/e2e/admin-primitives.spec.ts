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

/**
 * A10 separates "no data at all" from "no rows match the filter", and gives the
 * reason: keeping the header says the columns still exist and the list is not
 * broken.
 *
 * The assertion is that the refusal **arrives** — never that the data rows are
 * absent. `toHaveCount(0)` is satisfied the instant it is evaluated, before the
 * filter has been applied, so an absence assertion here could not fail.
 */
test('a filter matching nothing keeps the header and says so', async ({ page }) => {
	// The audit log rather than the documents list: the e2e database is minted
	// empty per run, so `/admin/documents` would have zero rows and hit the
	// *empty* branch instead of the *filtered-empty* one under test.
	// `signInAsAdmin` itself writes a `staff.login.succeeded` event, so the
	// audit log has rows by construction.
	await signInAsAdmin(page);
	await page.goto('/en/admin/audit');

	await page.getByTestId('audit-search').fill('zzzzzz-no-such-entry');

	await expect(page.getByTestId('table-no-matches')).toBeVisible();
	await expect(page.getByRole('columnheader').first()).toBeVisible();
});

/**
 * The states sheet is a development reference and must not exist in a built
 * server. The e2e suite runs against `build/index.js`, so this asserts the
 * production behaviour — which is the half that matters, and the half a dev
 * server cannot check.
 */
test('the states sheet is absent from a production build', async ({ page }) => {
	await signInAsAdmin(page);

	const response = await page.goto('/en/admin/_states');

	expect(response?.status()).toBe(404);
});
