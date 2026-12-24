import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { expect, test } from './fixtures';
import { recordEvent } from '../../src/lib/server/audit';
import { createDb } from '../../src/lib/server/db';
import {
	document as documentTable,
	documentCategory,
	documentTranslation,
	requester
} from '../../src/lib/server/db/schema';
import { seedDocument, seedRequester } from '../setup/fixtures';
import { gotoAdmin, signInAsAdmin, signInAsApprover } from '../helpers/admin';
import { drawnText } from '../helpers/pdf';

test('the dashboard renders its panels for an approver', async ({ page }) => {
	await signInAsApprover(page);
	await gotoAdmin(page, '/de/admin/insights');

	for (const name of [
		'Aktivität',
		'Von der Anfrage zum Zugang',
		'Zeit bis zur Entscheidung',
		'Wann Anfragen eingehen',
		'Am häufigsten heruntergeladen',
		'Am häufigsten angefragt',
		'Unternehmen'
	]) {
		await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
	}
	await expect(page.getByTestId('insights-requests')).toBeVisible();
	await expect(page.getByTestId('activity-grants')).toBeVisible();
	await expect(page.getByTestId('dashboard-funnel').locator('.lc-bar')).toHaveCount(4);

	const arrivals = page.getByTestId('insights-arrivals');
	await arrivals.locator('.lc-tooltip-rect').first().hover();
	await expect(page.locator('.lc-tooltip-root')).toContainText(/\d{2}:00 UTC: \d+ Anfragen?/);

	// Selecting a legend item leaves only its series drawn.
	const requests = page.getByTestId('activity-requests');
	await expect(requests.locator('.lc-bars')).toHaveCount(3);
	await page.getByRole('button', { name: /^Abgelehnt/ }).click();
	await expect(requests.locator('.lc-bars')).toHaveCount(1);
});

test('a chart also gives its figures as text', async ({ page }) => {
	await signInAsApprover(page);
	await gotoAdmin(page, '/en/admin/insights');

	const funnel = page.getByRole('table', { name: 'From request to access' });
	await expect(funnel.getByRole('row')).toHaveCount(4);
	await expect(funnel.getByRole('row', { name: /^Submitted \d+$/ })).toBeAttached();
});

test.describe('east of UTC', () => {
	test.use({ timezoneId: 'Pacific/Auckland' });

	test('both activity charts name the same days', async ({ page }) => {
		await signInAsApprover(page);
		await gotoAdmin(page, '/en/admin');

		const days = (chart: string) =>
			page.getByTestId(chart).locator('.lc-axis-tick-label').filter({ hasText: /[a-z]/i });
		await expect(days('activity-requests').first()).toBeVisible();
		const named = await days('activity-requests').allTextContents();
		expect(named.length).toBeGreaterThan(1);
		await expect(days('activity-downloads')).toHaveText(named);
	});
});

test('an admin sees the report link on a company page', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/companies/acme.example');

	await expect(page.getByRole('heading', { name: 'acme.example', level: 1 })).toBeVisible();
	await expect(page.getByTestId('company-report')).toBeVisible();
});

test('a company’s downloads are named by title, in the reader’s language', async ({ page }) => {
	const { db, close } = createDb(process.env.DATABASE_URL!);
	const suffix = randomUUID().slice(0, 8);
	const slug = `bericht-${suffix}`;
	const domain = `${suffix}.example`;
	const requesterId = await seedRequester(db, { email: `a@${domain}` });
	const documentId = await seedDocument(db, { slug, tier: 'request' });
	await db.insert(documentTranslation).values([
		{ documentId, locale: 'de', title: `Prüfbericht ${suffix}`, summary: null },
		{ documentId, locale: 'en', title: `Audit report ${suffix}`, summary: null }
	]);
	await recordEvent(db, {
		action: 'document.downloaded',
		actor: { type: 'requester', id: requesterId },
		subjectType: 'document_file',
		subjectId: randomUUID(),
		meta: { documentId, version: 1 }
	});
	try {
		await signInAsAdmin(page);
		await gotoAdmin(page, `/en/admin/companies/${domain}`);
		await expect(page.getByText(`Audit report ${suffix}`)).toBeVisible();
		await gotoAdmin(page, `/de/admin/companies/${domain}`);
		await expect(page.getByText(`Prüfbericht ${suffix}`)).toBeVisible();
	} finally {
		await db.delete(documentTable).where(eq(documentTable.id, documentId));
		await db.delete(documentCategory).where(eq(documentCategory.slug, `cat-${slug}`));
		await db.delete(requester).where(eq(requester.id, requesterId));
		await close();
	}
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
