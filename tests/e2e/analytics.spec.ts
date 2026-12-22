import { expect, test } from './fixtures';
import { gotoAdmin, signInAsAdmin, signInAsApprover } from '../helpers/admin';
import { drawnText } from '../helpers/pdf';

test('the dashboard renders its panels for an approver', async ({ page }) => {
	await signInAsApprover(page);
	await gotoAdmin(page, '/de/admin/insights');

	await expect(page.getByRole('heading', { name: 'Downloads' })).toBeVisible();
	await expect(page.getByRole('heading', { name: 'Von der Anfrage zum Zugang' })).toBeVisible();
	await expect(page.getByRole('heading', { name: 'Am häufigsten angefragt' })).toBeVisible();
	await expect(page.getByRole('heading', { name: 'Unternehmen' })).toBeVisible();
});

test('an admin sees the report link on a company page', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/companies/acme.example');

	await expect(page.getByRole('heading', { name: 'acme.example', level: 1 })).toBeVisible();
	await expect(page.getByTestId('company-report')).toBeVisible();
});

test('an approver does not see the report link on a company page', async ({ page }) => {
	await signInAsApprover(page);
	await gotoAdmin(page, '/de/admin/companies/acme.example');

	// The heading first: the link's absence alone holds before the page has rendered.
	await expect(page.getByRole('heading', { name: 'acme.example', level: 1 })).toBeVisible();
	await expect(page.getByTestId('company-report')).toHaveCount(0);
});

test('the access report is a PDF naming the company, for an admin', async ({ page }) => {
	await signInAsAdmin(page);

	const response = await page.request.get('/de/admin/companies/acme.example/report');
	expect(response.status()).toBe(200);
	expect(response.headers()['content-type']).toContain('application/pdf');
	// Whitespace is collapsed: a sentence that wraps arrives with a newline inside it.
	const text = (await drawnText(await response.body())).replace(/\s+/g, ' ');
	expect(text).toContain('acme.example');
	expect(text).toContain('the requesters known at this domain');
	expect(text).toContain('Agreement acceptances');
	expect(text).toContain('the agreement acceptances attributed to them');
	expect(text).not.toContain('does not include agreement acceptances');
});

test('the access report endpoint refuses an approver hitting the URL directly', async ({
	page
}) => {
	await signInAsApprover(page);

	const response = await page.request.get('/de/admin/companies/acme.example/report');
	expect(response.status()).toBe(403);
});

test('the audit CSV export returns text/csv for an admin', async ({ page }) => {
	await signInAsAdmin(page);

	const response = await page.request.get('/de/admin/audit/export');
	expect(response.status()).toBe(200);
	expect(response.headers()['content-type']).toContain('text/csv');
});

test('the audit CSV export refuses an approver', async ({ page }) => {
	await signInAsApprover(page);

	const response = await page.request.get('/de/admin/audit/export');
	expect(response.status()).toBe(403);
});
