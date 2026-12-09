import { randomUUID } from 'node:crypto';
import { expect, test } from './fixtures';
import { submitRequest } from '../../src/lib/server/access/requests';
import { verifyRequest } from '../../src/lib/server/access/verify';
import { createDb, type Db } from '../../src/lib/server/db';
import { gotoAdmin, signInAsAdmin, submitAndWait } from '../helpers/admin';
import { expectAccessible } from '../helpers/a11y';
import { API_CAPABILITIES } from '../../src/lib/api-types';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
	throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");
}

let db: Db;
let closeDb: () => Promise<void>;
/** A verified, undecided request: the record the two cases below need. */
let waiting: { id: string; email: string };

test.beforeAll(async () => {
	({ db, close: closeDb } = createDb(databaseUrl));

	// Seeded here rather than borrowed from `admin-requests.spec.ts`: the e2e
	// database is minted empty per run, and specs run in parallel workers, so a
	// row another file happens to have written is not a fixture this one has.
	//
	// A tier blanket rather than explicit documents — the request only has to
	// exist and be waiting, and asking for a tier needs no document fixture.
	// The generated domain matches no rule, so evaluation leaves it pending.
	const email = `primitives-${randomUUID()}@nomatch-${Date.now()}.example`;
	const { requestId, magicLinkToken } = await submitRequest(db, {
		email,
		name: 'E2E Person',
		company: 'Acme',
		justification: null,
		documentIds: [],
		tiers: ['request'],
		locale: 'en',
		linkTtlMinutes: 60
	});

	const outcome = await verifyRequest(db, {
		token: magicLinkToken,
		ip: null,
		ua: null,
		locale: 'en',
		grantTtlDays: 30
	});

	if (!outcome.ok || outcome.status !== 'pending') {
		throw new Error(`fixture request is not pending — got ${JSON.stringify(outcome)}`);
	}

	waiting = { id: requestId, email };
});

test.afterAll(async () => {
	await closeDb();
});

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
	// **The labels list, not the audit log.** The e2e database is minted empty
	// per run, so most admin tables would hit the *empty* branch rather than the
	// *filtered-empty* one under test; the audit log used to be the way round
	// that, because signing in writes a row into it by construction. It no
	// longer has a search box — A5's filter bar is one row and a client-side box
	// over a keyset-paginated log narrows only the page it can see (§9.4) — so
	// this case seeds the one row it needs instead, through the form.
	await signInAsAdmin(page);

	// `gotoAdmin`, not `page.goto`: this case types into a form, and the helper
	// exists because a fill that lands before hydration is the repo's documented
	// silent failure. `bind:value` happens to adopt a pre-hydration value, so
	// this would mostly pass — "mostly" is the reason every admin spec goes
	// through the helper rather than deciding case by case.
	await gotoAdmin(page, '/en/admin/labels');

	// A key, lowercase with no dots (`^[a-z0-9][a-z0-9_-]*$`), unique per run:
	// worker processes share one database.
	const key = `empty-${randomUUID().slice(0, 8)}`;
	await page.getByTestId('label-key').fill(key);
	await submitAndWait(page, 'label-create', '?/create');

	// The row, not the search box: the box renders whether or not the create
	// landed, so waiting on it would be waiting on nothing.
	await expect(page.getByTestId(`label-row-${key}`)).toBeVisible();

	await page.getByTestId('label-row-search').fill('zzzzzz-no-such-entry');

	await expect(page.getByTestId('label-row-no-matches')).toBeVisible();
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
	await gotoAdmin(page, `/en/admin/requests/${waiting.id}`);

	// The record segment is the route's to supply, and this is the assertion
	// that says a route actually supplied one. Its text is the same string the
	// page's <h1> shows, so the bar and the heading cannot disagree (spec §7.3).
	await expect(page.getByTestId('admin-breadcrumb-record')).toHaveText(waiting.email);
	await expect(page.getByTestId('admin-breadcrumb')).toContainText('Requests');
});

test('the Requests entry carries a count when something is waiting', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin/requests');

	// This file's own pending request is waiting, so the badge must be there.
	// An absence assertion could not fail here — `toHaveCount(0)` is satisfied
	// the instant it is evaluated — so this asserts the badge arrives.
	//
	// Visibility rather than the number: the count is deployment-wide and other
	// workers are seeding requests of their own, so any exact figure asserted
	// here would be a race.
	//
	// Given a window longer than the memo behind the badge
	// (`OPEN_REQUEST_CACHE_MS`, 5s): that memo lives in the server process and
	// is shared by every worker, so a count taken before this file seeded its
	// request can still be the one being served. Without the wait this passes
	// alone and fails in the suite, which is how the memo's window came to be
	// re-derived rather than copied from the audit sink's.
	await expect(page.getByTestId('admin-nav-requests-count')).toBeVisible({ timeout: 15_000 });
});

test('the grants table sheds two columns at a narrow viewport', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin/grants');

	// Wide: every column. `hideBelow` is a CSS class, so this is about what is
	// painted, not about what the row model contains — which is the point of
	// doing it in CSS (spec §5.1): a no-JS operator sheds the same columns.
	await page.setViewportSize({ width: 1440, height: 900 });
	await expect(page.getByRole('columnheader', { name: 'Company' })).toBeVisible();
	await expect(page.getByRole('columnheader', { name: 'Granted' })).toBeVisible();

	// Narrow: A9 moves Firma and Erteilt into the detail view — and it names the
	// width at which that happens, "unter 1024 px", which is `lg`.
	//
	// 900, not 640. At 640 this assertion held under `hideBelow: 'md'` too, so it
	// never pinned the breakpoint it exists to pin — which is how the columns
	// came to shed 256px later than A9 draws them without the suite noticing.
	// 900 is A9's own frame, and it is the width the shell already becomes a nav
	// strip at, so the two now have to move together or this fails.
	await page.setViewportSize({ width: 900, height: 900 });
	await expect(page.getByRole('columnheader', { name: 'Company' })).toBeHidden();
	await expect(page.getByRole('columnheader', { name: 'Granted' })).toBeHidden();

	// And the ones that stay, stay — a shed column must not take the table
	// with it.
	await expect(page.getByRole('columnheader', { name: 'Status' })).toBeVisible();

	// A9 also moves the operator into the top bar at this width: the sidebar's
	// footer would otherwise be a third full-width row between the nav strip and
	// the content. The way out has to survive the move, which is why the avatar
	// is not alone there.
	await expect(page.getByTestId('sign-out')).toBeHidden();
	await expect(page.getByTestId('staff-avatar')).toBeVisible();
	await expect(page.getByTestId('sign-out-narrow')).toBeVisible();

	// Wide again: exactly one of the two, never both.
	await page.setViewportSize({ width: 1440, height: 900 });
	await expect(page.getByTestId('sign-out')).toBeVisible();
	await expect(page.getByTestId('sign-out-narrow')).toBeHidden();
});

test('a wide table scrolls to its last column in German at 900px', async ({ page }) => {
	await signInAsAdmin(page);
	await page.setViewportSize({ width: 900, height: 900 });
	// The audit log always has rows (signing in writes one) and its subject
	// column is the widest in the console: at the larger steps it outgrew the
	// card, and a wrapper that only clipped its corners sliced it mid-word with
	// no way to reach the rest.
	await gotoAdmin(page, '/de/admin/audit');

	const table = page.getByRole('table');
	const wrapper = table.locator('xpath=..');
	// Precondition: at this width the table really is wider than its card.
	expect(await wrapper.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);

	// A wheel, not `scrollLeft`: script can scroll an `overflow: hidden` box,
	// a person cannot, and the person is who this is about.
	await wrapper.hover();
	await page.mouse.wheel(2000, 0);
	await expect.poll(() => wrapper.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
});

test('a status badge stays on one line in German at 900px', async ({ page }) => {
	await signInAsAdmin(page);
	await page.setViewportSize({ width: 900, height: 900 });

	// A token with no expiry reads "Aktiv · Kein Ablauf" — the longest badge the
	// console draws, and the one that broke into a three-line pill at A9 width.
	await gotoAdmin(page, '/de/admin/tokens/new');
	await page.getByTestId('token-name').fill(`e2e-${randomUUID().slice(0, 8)}`);
	await page.getByTestId(`token-capability-${API_CAPABILITIES[0]}`).check();
	await submitAndWait(page, 'token-create', '/admin/tokens');
	await gotoAdmin(page, '/de/admin/tokens');

	const badge = page.locator('[data-testid^="token-state-"]').first();
	await expect(badge).toBeVisible();
	const box = await badge.boundingBox();
	// One line of the 13.5px step with its padding is ~24px; two lines is ~44.
	expect(box!.height).toBeLessThan(32);
});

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

/**
 * The portal primitives have no page of their own until the portal is rebuilt
 * on them, so they are checked where they are shown: the states sheet, in both
 * colour schemes.
 *
 * That sheet 404s in the build this suite runs against (asserted above), so
 * this case needs a dev server and is skipped without one:
 * `STATES_URL=http://localhost:5173 pnpm test:e2e tests/e2e/admin-primitives.spec.ts --project=app --no-deps`.
 * `SHOTS=1` also saves the section, for comparing against the figures.
 */
test.describe('the portal primitives on the states sheet', () => {
	test.skip(!process.env.STATES_URL, 'the states sheet exists only on a dev server');
	test.use({ baseURL: process.env.STATES_URL });
	// One after the other: Vite answers a module compiled for one page with a
	// full reload of every open page, which aborts the other case's navigation.
	test.describe.configure({ mode: 'serial' });

	for (const colorScheme of ['light', 'dark'] as const) {
		test(`pass axe in ${colorScheme}`, async ({ page }) => {
			await page.emulateMedia({ colorScheme });
			await signInAsAdmin(page);
			await gotoAdmin(page, '/en/admin/_states');

			const section = page.getByTestId('states-portal');
			await expect(section).toBeVisible();
			await expectAccessible(page);

			if (process.env.SHOTS) {
				await section.screenshot({ path: `screenshots/portal-primitives-${colorScheme}.png` });
			}
		});
	}
});
