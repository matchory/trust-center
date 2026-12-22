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

// `acme.example` names no seeded requester in this file — companyDetail()
// returns empty lists for a domain with none (analytics/index.ts short-circuits
// on `ids.length === 0`), and reportBody() still names the domain in every
// section regardless, so the page and the report both render without a fixture.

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

	// Prove the page actually rendered before trusting the link's absence:
	// `toHaveCount(0)` alone is satisfied the instant it is evaluated, before
	// any response has even landed, so it can never fail on its own.
	await expect(page.getByRole('heading', { name: 'acme.example', level: 1 })).toBeVisible();
	await expect(page.getByTestId('company-report')).toHaveCount(0);
});

test('the access report is a PDF naming the company, for an admin', async ({ page }) => {
	await signInAsAdmin(page);

	const response = await page.request.get('/de/admin/companies/acme.example/report');
	expect(response.status()).toBe(200);
	expect(response.headers()['content-type']).toContain('application/pdf');
	// The domain alone would pass on a PDF carrying nothing but a title. Spec §7
	// asks for the scope statement too, because that paragraph is what makes the
	// document evidence rather than a list: it says what the report covers, what
	// it leaves out, and why a name can be missing from it. Whitespace is
	// collapsed first — the layout engine emits one drawn run per line, so a
	// sentence that wraps arrives with a newline inside it.
	const text = (await drawnText(await response.body())).replace(/\s+/g, ' ');
	expect(text).toContain('acme.example');
	expect(text).toContain('the requesters known at this domain');
	// Design §4's four sections, through the real PDF engine rather than through
	// `reportBody`'s string. The unit tests pin what the Markdown says; only this
	// proves the two new sections survive layout into the artifact that leaves
	// the building — a heading the engine silently dropped would pass every one
	// of them.
	expect(text).toContain('Agreement acceptances');
	expect(text).toContain('the agreement acceptances attributed to them');
	// The scope statement must no longer disclaim what the report now carries.
	expect(text).not.toContain('does not include agreement acceptances');
});

// The case that matters most: the button's absence on the company page is
// only an affordance, and `requireAdminRole` inside the endpoint is the actual
// gate — this is the only case that asserts it.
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
