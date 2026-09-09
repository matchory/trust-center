import { expect, test } from './fixtures';
import { gotoAdmin, signInAsAdmin } from '../helpers/admin';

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

	// `gotoAdmin`, not `page.goto`: this case types into a form, and the helper
	// exists because a fill that lands before hydration is the repo's documented
	// silent failure. `bind:value` happens to adopt a pre-hydration value, so
	// this would mostly pass — "mostly" is the reason every admin spec goes
	// through the helper rather than deciding case by case.
	await gotoAdmin(page, '/en/admin/audit');

	await page.getByTestId('audit-search').fill('zzzzzz-no-such-entry');

	await expect(page.getByTestId('audit-no-matches')).toBeVisible();
	await expect(page.getByRole('columnheader').first()).toBeVisible();
});

/**
 * The states sheet is a development reference and must be unreachable through a
 * shipped console. That is a **runtime** refusal, not a build-time exclusion:
 * `import.meta.env.DEV` in the page's `load` dead-codes the branch inside that
 * file only, and SvelteKit still compiles `+page.svelte` into its own client
 * chunk and lists the route path in the client manifest — confirmed by building
 * this branch and grepping `build/client/`. So what is asserted here is the 404,
 * which is exactly what `+page.server.ts` promises and all it promises.
 *
 * The e2e suite runs against `build/index.js`, so this exercises the production
 * branch of that guard — the half a dev server cannot check.
 */
test('the states sheet 404s in a production build', async ({ page }) => {
	await signInAsAdmin(page);

	const response = await page.goto('/en/admin/_states');

	expect(response?.status()).toBe(404);
});

test('the top bar names where you are, and keeps the theme control', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin/grants');

	// Two segments on a list screen: the organisation and the section. The
	// third appears only where a route returns one (spec §7.3).
	const crumb = page.getByTestId('admin-breadcrumb');
	await expect(crumb).toContainText('Grants');
	await expect(page.getByTestId('admin-breadcrumb-record')).toHaveCount(0);

	// The theme control moved out of the sidebar footer and kept its ids, so
	// nothing that drives it had to change (spec §10).
	await expect(page.getByTestId('theme-dark')).toBeVisible();
	await expect(page.getByTestId('sign-out')).toBeVisible();
});

test('a detail route names its record in the breadcrumb', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin/requests');

	// Whatever the first row is, opening it must name it — the breadcrumb's
	// third segment is the route's to supply and this is the assertion that
	// says a route actually supplied one.
	//
	// `tr[data-testid^="request-"]`, not a `-row-` id: `DataTable` composes
	// row ids as `{testIdPrefix}-{row.id}` with no `-row-` segment, and this
	// page passes `testIdPrefix="request"`. The `tr` qualifier keeps it off
	// `request-detail-*` ids on other screens.
	const firstRow = page.locator('tr[data-testid^="request-"]').first();
	await firstRow.getByRole('link').first().click();

	await expect(page.getByTestId('admin-breadcrumb-record')).toBeVisible();
	await expect(page.getByTestId('admin-breadcrumb')).toContainText('Requests');
});
