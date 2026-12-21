import { randomUUID } from 'node:crypto';
import { expect, test } from './fixtures';
import { expectAccessible } from '../helpers/a11y';
import { gotoAdmin, signInAsAdmin } from '../helpers/admin';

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

test('signed in, a portal error carries the staff bar and leads to the console', async ({
	page
}) => {
	await signInAsAdmin(page);

	for (const [path, testId, back] of [
		[NOWHERE, 'root-error', 'root-error-back'],
		[PORTAL_MISSING, 'portal-error', 'portal-error-back']
	] as const) {
		const response = await page.goto(path);
		expect(response?.status(), path).toBe(404);
		expect(response?.headers()['cache-control'], path).toContain('no-store');
		await expect(page.getByTestId(testId)).toBeVisible();

		const bar = page.getByTestId('staff-bar');
		await expect(bar).toContainText(/Angemeldet als \S+@\S+/);
		await expect(page.getByTestId('staff-bar-console')).toHaveAttribute('href', '/de/admin');
		await expect(page.getByTestId(back)).toHaveAttribute('href', '/de/admin');
		await expect(page.getByTestId(back)).toHaveText('Zurück zur Verwaltung');
	}

	// The bar is the error pages' alone: a page that worked does not draw it.
	await page.goto('/de');
	await expect(page.getByTestId('staff-bar')).toHaveCount(0);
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
