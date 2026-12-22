import { randomUUID } from 'node:crypto';
import { expect, test } from './fixtures';
import { expectAccessible } from '../helpers/a11y';
import { gotoAdmin, signInAsAdmin, signInAsApprover, signInAsContributor } from '../helpers/admin';

// A subscriber token that matches nobody: the manage page answers 404 from its
// load, inside the portal layout, so this is the portal's own error page.
const PORTAL_MISSING = '/de/subscribe/manage?token=no-such-token';
// No route matches this, so the root error page answers it.
const NOWHERE = '/de/no-such-page';

test('a missing record in the console keeps the shell and leads back to it', async ({ page }) => {
	await signInAsAdmin(page);
	const response = await gotoAdmin(page, `/de/admin/controls/${randomUUID()}`);

	expect(response?.status()).toBe(404);
	expect(response?.headers()['cache-control']).toContain('no-store');
	const error = page.getByTestId('admin-error');
	await expect(error.getByRole('heading', { level: 1 })).toHaveText('Nicht gefunden');
	await expect(error).toContainText('existiert nicht oder wurde gelöscht');
	await expect(page.getByTestId('admin-error-back')).toHaveAttribute('href', '/de/admin');
	// The console's own chrome is still there: the section is a linked crumb.
	await expect(
		page.getByTestId('admin-breadcrumb').getByRole('link', { name: 'Maßnahmen' })
	).toHaveAttribute('href', '/de/admin/controls');
	await expect(page).toHaveTitle(/^Nicht gefunden – /);
});

test('signed in, a portal error carries the staff bar and leads to the portal and the console', async ({
	page
}) => {
	await signInAsAdmin(page);

	for (const [path, testId, back, console] of [
		[NOWHERE, 'root-error', 'root-error-back', 'root-error-console'],
		[PORTAL_MISSING, 'portal-error', 'portal-error-back', 'portal-error-console']
	] as const) {
		const response = await page.goto(path);
		expect(response?.status(), path).toBe(404);
		expect(response?.headers()['cache-control'], path).toContain('no-store');
		await expect(page.getByTestId(testId)).toBeVisible();

		const bar = page.getByTestId('staff-bar');
		await expect(bar).toContainText(/Angemeldet als \S+@\S+/);
		await expect(page.getByTestId('staff-bar-console')).toHaveAttribute('href', '/de/admin');
		// The visitor was on the portal, so its overview is the way back; the
		// console is offered beside it, as the bar above offers it.
		await expect(page.getByTestId(back)).toHaveAttribute('href', '/de');
		await expect(page.getByTestId(back)).toHaveText('Zurück zur Übersicht');
		await expect(page.getByTestId(console)).toHaveAttribute('href', '/de/admin');
		await expect(page.getByTestId(console)).toHaveText('Zurück zur Verwaltung');
	}
});

test('signed in, an address under the console no route matches leads back to the console', async ({
	page
}) => {
	await signInAsAdmin(page);
	const response = await page.goto('/de/admin/no-such-section/deeper');
	expect(response?.status()).toBe(404);
	await expect(page.getByTestId('root-error-back')).toHaveAttribute('href', '/de/admin');
	await expect(page.getByTestId('root-error-console')).toHaveCount(0);
});

test('the root error page carries the portal footer and the Trust Center wordmark', async ({
	page
}) => {
	await page.goto(NOWHERE);
	await expect(page.getByTestId('root-error')).toBeVisible();
	await expect(page.getByTestId('portal-footer')).toBeVisible();
	await expect(page.locator('header').getByRole('link').first()).toContainText('Trust Center');
});

test('an address no route matches keeps the navigation and the languages', async ({ page }) => {
	await page.goto(NOWHERE);
	await expect(page.getByTestId('nav-overview')).toHaveAttribute('href', '/de');
	await page.getByTestId('locale-switch-en').click();
	await expect(page).toHaveURL(/\/en\/no-such-page$/);
	await expect(page.getByRole('heading', { level: 1 })).toHaveText('Page not found');

	// A staff member lost in the console is not shown the portal's.
	await signInAsAdmin(page);
	await page.goto('/de/admin/no-such-section');
	await expect(page.getByTestId('root-error')).toBeVisible();
	await expect(page.getByTestId('nav-overview')).toHaveCount(0);
});

test('a refused page that is in no section is named all the same', async ({ page }) => {
	await signInAsContributor(page);
	const company = await page.goto('/de/admin/companies/acme.example');
	expect(company?.status()).toBe(403);
	await expect(page).toHaveURL(/\/de\/admin\/refused\?from=companies$/);
	await expect(page.getByTestId('admin-error')).toContainText(
		'Ihre Rolle umfasst die Unternehmensseiten nicht.'
	);

	// An approver reads company pages, so only the report is refused them.
	// The identity provider keeps a session of its own, so both go.
	await page.context().clearCookies();
	await signInAsApprover(page);
	await page.goto('/de/admin/companies/acme.example/report');
	await expect(page).toHaveURL(/\/de\/admin\/refused\?from=companies\/report$/);
	await expect(page.getByTestId('admin-error')).toContainText(
		'Ihre Rolle umfasst die Zugangsberichte zu Unternehmen nicht.'
	);
	await page.goto('/de/admin/refused?from=companies');
	await expect(page).toHaveURL(/\/de\/admin$/);
});

test('signed in, every portal page carries the staff bar; signed out, none does', async ({
	page,
	request
}) => {
	const anonymous = await request.get('/de');
	expect(anonymous.headers()['cache-control']).toContain('s-maxage=60');
	expect(await anonymous.text()).not.toContain('data-testid="staff-bar"');

	await signInAsAdmin(page);
	const response = await page.goto('/de');
	expect(response?.headers()['cache-control']).toBe('private, no-store');
	await expect(page.getByTestId('staff-bar')).toContainText(/Angemeldet als \S+@\S+/);
	await expect(page.getByTestId('staff-bar-console')).toHaveAttribute('href', '/de/admin');
});

test('a role refusal renders in the console with the role-trimmed navigation', async ({ page }) => {
	await signInAsContributor(page);
	const response = await page.goto('/de/admin/requests');

	expect(response?.status()).toBe(403);
	await expect(page).toHaveURL(/\/de\/admin\/refused\?from=requests$/);
	const error = page.getByTestId('admin-error');
	await expect(error.getByRole('heading', { level: 1 })).toHaveText('Kein Zugriff');
	await expect(error).toContainText('Ihre Rolle umfasst den Bereich „Anfragen“ nicht.');
	await expect(page.getByTestId('admin-error-back')).toHaveAttribute('href', '/de/admin');
	// The shell is the contributor's: the library, never the requests.
	await expect(page.getByTestId('admin-nav-library')).toBeVisible();
	await expect(page.getByTestId('admin-nav-requests')).toHaveCount(0);
});

test('signed out, an error page has no staff bar and leads to the portal home', async ({
	page
}) => {
	for (const [path, back] of [
		[NOWHERE, 'root-error-back'],
		[PORTAL_MISSING, 'portal-error-back']
	] as const) {
		const response = await page.goto(path);
		expect(response?.status(), path).toBe(404);
		expect(response?.headers()['cache-control'], path).toContain('no-store');
		await expect(page.getByTestId(back)).toHaveAttribute('href', '/de');
		await expect(page.getByTestId('staff-bar')).toHaveCount(0);
		await expect(page.locator('a[href*="/admin"]')).toHaveCount(0);
	}
});

test('a portal page a staff member is shown is never left in a shared cache', async ({
	page,
	request
}) => {
	// Signed out, the page keeps the portal's shared-cache directive ...
	const anonymous = await request.get('/de/subscribe');
	expect(anonymous.headers()['cache-control']).toContain('s-maxage=60');

	// ... signed in, its data names the staff member, so it is private.
	await signInAsAdmin(page);
	const response = await page.goto('/de/subscribe');
	expect(response?.status()).toBe(200);
	expect(response?.headers()['cache-control']).toBe('private, no-store');
});

test("a portal page's data is shared signed out and private signed in", async ({
	page,
	request
}) => {
	const anonymous = await request.get('/de/subscribe/__data.json');
	expect(anonymous.status()).toBe(200);
	expect(anonymous.headers()['cache-control']).toContain('s-maxage=60');

	await signInAsAdmin(page);
	const staff = await page.request.get('/de/subscribe/__data.json');
	expect(staff.status()).toBe(200);
	expect(staff.headers()['cache-control']).toBe('private, no-store');
	expect(await staff.text()).toContain('staffEmail');
});

test('the console error page and the staff bar are accessible in both schemes', async ({
	page
}) => {
	await signInAsAdmin(page);
	for (const scheme of ['light', 'dark'] as const) {
		await page.emulateMedia({ colorScheme: scheme });
		for (const path of [`/de/admin/controls/${randomUUID()}`, NOWHERE, PORTAL_MISSING]) {
			await page.goto(path);
			await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
			await expectAccessible(page);
		}
	}
});

test('the refusal page refuses only what the role does not reach', async ({ page }) => {
	await signInAsAdmin(page);
	// No key, an unknown one, and a section an admin reaches: nothing to refuse,
	// so the page sends the admin on to the console rather than saying so.
	for (const search of ['', '?from=no-such-section', '?from=audit', '?from=../../de']) {
		const response = await page.goto(`/de/admin/refused${search}`);
		expect(response?.status(), search).toBe(200);
		await expect(page, search).toHaveURL(/\/de\/admin$/);
	}
});

test('a refused sign-in keeps its own sentence, not the generic refusal', async ({ page }) => {
	// `no_role` answers 403, the status the generic "no access" wording is for;
	// the sign-in failure's per-reason message must win over it.
	const response = await page.goto('/de/auth/sso/failed?reason=no_role');
	expect(response?.status()).toBe(403);
	await expect(page.getByTestId('root-error')).toBeVisible();
	await expect(page.getByRole('heading', { level: 1 })).toHaveText('Anmeldung fehlgeschlagen');
	await expect(page.getByTestId('root-error')).toContainText(
		'Ihr Konto gehört keiner Gruppe an, die dieses Trust Center nutzen darf.'
	);
});

test('a sign-in failure another attempt can fix still offers "Sign in again"', async ({ page }) => {
	const response = await page.goto('/en/auth/sso/failed?reason=expired');
	expect(response?.status()).toBe(400);
	await expect(page.getByTestId('root-error-sign-in')).toHaveAttribute('href', '/auth/sso/login');
	await expect(page.getByTestId('root-error-sign-in')).toHaveText('Sign in again');
	await expect(page.getByTestId('root-error-ask-admin')).toHaveCount(0);
});
