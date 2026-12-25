import { eq, inArray } from 'drizzle-orm';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	answer as answerTable,
	controlEvidence,
	document as documentTable,
	documentFile,
	subprocessor
} from '../../src/lib/server/db/schema';
import { setAnswerTranslation } from '../../src/lib/server/content/answers';
import { deleteAnswerCategories, insertAnswerCategory } from '../helpers/answers';
import { cleanupPortal, seedPortal, type PortalSeed } from '../helpers/portal';
import { applyFixtureTheme, resetTheme, withBranding } from '../helpers/theme';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
	throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");
}

let db: Db;
let closeDb: (() => Promise<void>) | undefined;
let seed: PortalSeed | undefined;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
	({ db, close: closeDb } = createDb(databaseUrl));
	seed = await seedPortal(db);
	const mfa = seed.controlGroups[0]!.controls[0]!;
	await db
		.insert(controlEvidence)
		.values({ controlId: mfa.id, documentId: seed.documents.public.id });
});

test.afterAll(async () => {
	try {
		await resetTheme(db);
	} finally {
		try {
			if (seed) await cleanupPortal(db, seed);
		} finally {
			await closeDb?.();
		}
	}
});

const DAY = 86_400_000;

test.describe('documents page', () => {
	test('names the page and describes it for search engines, not on the page', async ({ page }) => {
		await page.goto('/en/documents');
		await expect(page.getByRole('heading', { level: 1 })).toHaveText('Documents');
		await expect(page.locator('meta[name="description"]')).toHaveAttribute(
			'content',
			'Certificates, reports, policies and agreements.'
		);
		await expect(page).toHaveTitle(/Documents/);
	});

	test('groups the register by category, one block each', async ({ page }) => {
		await page.goto('/en/documents');
		for (const category of seed!.categories) {
			await expect(page.getByTestId(`category-${category.slug}`)).toBeVisible();
		}
		const first = page.getByTestId(`category-${seed!.categories[0]!.slug}`);
		await expect(first.getByRole('heading', { level: 2 })).toHaveText('Certificates');
		await expect(first.getByRole('table', { name: 'Certificates' })).toBeVisible();
		await expect(first.getByRole('columnheader')).toHaveText([
			'Document',
			'Access',
			'Updated',
			'Action'
		]);
	});

	test('rows carry the document, its access in plain words and the right action', async ({
		page
	}) => {
		const { public: open, request, nda } = seed!.documents;
		await page.goto('/en/documents');

		const publicRow = page.getByTestId(`document-${open.slug}`);
		await expect(publicRow).toHaveAttribute('id', `document-${open.slug}`);
		await expect(publicRow).toContainText('ISO/IEC 27001 certificate');
		await expect(publicRow).toContainText(
			'The current certificate for our information security management system.'
		);
		await expect(
			publicRow.getByText('Public', { exact: true }).filter({ visible: true })
		).toBeVisible();
		await expect(publicRow.locator('time').filter({ visible: true })).toHaveText(
			/^[A-Z][a-z]{2} \d{1,2}, \d{4}$/
		);
		const download = publicRow.getByRole('link', { name: /^Download PDF, / });
		await expect(download).toHaveAttribute('href', `/api/documents/${open.fileId}`);
		await expect(download).toHaveAccessibleName('Download PDF, ISO/IEC 27001 certificate');
		await expect(publicRow).toContainText(/\d(\.\d)? ?(B|kB|MB)\b/);

		const requestRow = page.getByTestId(`document-${request.slug}`);
		await expect(
			requestRow.getByText('On request', { exact: true }).filter({ visible: true })
		).toBeVisible();
		await expect(requestRow.getByRole('link', { name: /^Request access, / })).toHaveAttribute(
			'href',
			`/en/request?document=${request.id}`
		);
		await expect(requestRow.getByRole('link', { name: /Download/ })).toHaveCount(0);

		const ndaRow = page.getByTestId(`document-${nda.slug}`);
		await expect(
			ndaRow.getByText('NDA required', { exact: true }).filter({ visible: true })
		).toBeVisible();
		await expect(ndaRow.getByRole('link', { name: /^Request access, / })).toHaveAttribute(
			'href',
			`/en/request?document=${nda.id}`
		);
	});

	test('offers one filter link per access that occurs, counted, with All current', async ({
		page
	}) => {
		await page.goto('/en/documents');
		const filter = page.getByRole('navigation', { name: 'Filter by access' });
		await expect(filter.getByTestId('documents-filter-all')).toHaveText('All');
		await expect(filter.getByTestId('documents-filter-all')).toHaveAttribute(
			'aria-current',
			'true'
		);
		await expect(filter.getByTestId('documents-filter-public')).toHaveText('Public (1)');
		await expect(filter.getByTestId('documents-filter-request')).toHaveText('On request (1)');
		await expect(filter.getByTestId('documents-filter-nda')).toHaveText('NDA required (1)');
		await expect(filter.getByTestId('documents-filter-nda')).not.toHaveAttribute('aria-current');
		await expect(filter.getByTestId('documents-filter-nda')).toHaveAttribute(
			'href',
			'/en/documents?access=nda'
		);
	});

	test('?access=nda shows only the NDA document and marks its filter current', async ({ page }) => {
		await page.goto('/en/documents?access=nda');
		await expect(page.getByTestId(`document-${seed!.documents.nda.slug}`)).toBeVisible();
		await expect(page.getByTestId(`document-${seed!.documents.public.slug}`)).toHaveCount(0);
		await expect(page.getByTestId(`document-${seed!.documents.request.slug}`)).toHaveCount(0);
		await expect(page.locator('[data-testid^="category-"]')).toHaveCount(1);

		const nda = page.getByTestId('documents-filter-nda');
		await expect(nda).toHaveAttribute('aria-current', 'true');
		await expect(page.getByTestId('documents-filter-all')).not.toHaveAttribute('aria-current');
		await expect(nda).toHaveAttribute('href', '/en/documents');
		await expect(page.getByTestId('documents-filter-all')).toHaveAttribute('href', '/en/documents');
		await expect(page.getByTestId('documents-filter-request')).toHaveAttribute(
			'href',
			'/en/documents?access=request&access=nda'
		);
	});

	test('the filter is repeatable, and an unknown value is ignored', async ({ page }) => {
		await page.goto('/en/documents?access=request&access=nda&access=request');
		await expect(page.locator('[data-testid^="document-"]')).toHaveCount(2);
		await expect(page.getByTestId('documents-filter-request')).toHaveAttribute(
			'aria-current',
			'true'
		);
		await expect(page.getByTestId('documents-filter-nda')).toHaveAttribute('aria-current', 'true');

		await page.goto('/en/documents?access=bogus');
		await expect(page.locator('[data-testid^="document-"]')).toHaveCount(3);
		await expect(page.getByTestId('documents-filter-all')).toHaveAttribute('aria-current', 'true');
	});

	test('a filter link works without script: following it changes the list', async ({ page }) => {
		await page.goto('/en/documents');
		await page.getByTestId('documents-filter-public').click();
		await expect(page).toHaveURL(/\/en\/documents\?access=public$/);
		await expect(page.locator('[data-testid^="document-"]')).toHaveCount(1);
	});

	test('the Validity column appears only in a category where a file has dates', async ({
		page
	}) => {
		const [file] = await db
			.update(documentFile)
			.set({
				validFrom: new Date(Date.now() - 100 * DAY),
				validUntil: new Date(Date.now() + 30 * DAY)
			})
			.where(eq(documentFile.id, seed!.documents.public.fileId))
			.returning({ id: documentFile.id });
		expect(file).toBeDefined();

		await page.goto('/en/documents');
		const dated = page.getByTestId(`category-${seed!.categories[0]!.slug}`);
		await expect(dated.getByRole('columnheader')).toHaveText([
			'Document',
			'Access',
			'Validity',
			'Updated',
			'Action'
		]);
		const row = page.getByTestId(`document-${seed!.documents.public.slug}`);
		await expect(row.locator('[data-tone="warn"]').filter({ visible: true })).toHaveText(
			'Expiring soon'
		);
		await expect(row).toContainText(/Valid until [A-Z][a-z]{2} \d{1,2}, \d{4}/);

		const other = page.getByTestId(`category-${seed!.categories[1]!.slug}`);
		await expect(other.getByRole('columnheader', { name: 'Validity' })).toHaveCount(0);
		await expect(other.getByRole('columnheader')).toHaveCount(4);
	});

	test('with only one access in the portal there is no filter, and a hand-edited one can be cleared', async ({
		page
	}) => {
		const gated = [seed!.documents.request.id, seed!.documents.nda.id];
		await db.update(documentTable).set({ status: 'draft' }).where(inArray(documentTable.id, gated));
		try {
			await page.goto('/en/documents');
			await expect(page.getByTestId(`document-${seed!.documents.public.slug}`)).toBeVisible();
			await expect(page.getByRole('navigation', { name: 'Filter by access' })).toHaveCount(0);

			await page.goto('/en/documents?access=nda');
			const empty = page.getByTestId('documents-filter-empty');
			await expect(empty).toContainText('No documents match this filter.');
			await expect(empty.getByRole('link', { name: 'Show all documents' })).toHaveAttribute(
				'href',
				'/en/documents'
			);
			await expect(page.locator('[data-testid^="document-"]')).toHaveCount(0);
		} finally {
			await db
				.update(documentTable)
				.set({ status: 'published' })
				.where(inArray(documentTable.id, gated));
		}
	});

	test('reads in German with the formal address and German dates', async ({ page }) => {
		await page.goto('/de/documents');
		await expect(page.getByRole('heading', { level: 1 })).toHaveText('Dokumente');
		await expect(page.getByRole('navigation', { name: 'Nach Zugang filtern' })).toBeVisible();
		await expect(page.getByTestId('documents-filter-all')).toHaveText('Alle');
		await expect(page.getByTestId('documents-filter-nda')).toHaveText('NDA erforderlich (1)');
		const publicRow = page.getByTestId(`document-${seed!.documents.public.slug}`);
		await expect(publicRow.locator('time').filter({ visible: true })).toHaveText(
			/^\d{2}\.\d{2}\.\d{4}$/
		);
		await expect(publicRow.getByRole('link')).toHaveAttribute(
			'href',
			`/api/documents/${seed!.documents.public.fileId}`
		);
		await expect(publicRow.getByTestId('fallback-notice')).toBeVisible();
		await expect(
			page
				.getByTestId(`document-${seed!.documents.request.slug}`)
				.getByRole('link', { name: /^Zugang anfragen, / })
		).toBeVisible();
	});
});

test.describe('security controls page', () => {
	test('names the page and describes it for search engines', async ({ page }) => {
		await page.goto('/en/controls');
		await expect(page.getByRole('heading', { level: 1 })).toHaveText('Security controls');
		await expect(page.locator('meta[name="description"]')).toHaveAttribute(
			'content',
			'Technical and organisational security controls and their status.'
		);
	});

	test('a group summarises its shown controls and hides the ones that do not apply', async ({
		page
	}) => {
		const [access, resilience] = seed!.controlGroups;
		await page.goto('/en/controls');

		const accessBlock = page.getByTestId(`control-group-${access!.slug}`);
		await expect(accessBlock.getByRole('heading', { level: 2 })).toHaveText('Access control');
		await expect(accessBlock).toContainText('Who may reach systems and data');
		await expect(accessBlock).toContainText('1 of 2 in place');

		const resilienceBlock = page.getByTestId(`control-group-${resilience!.slug}`);
		await expect(resilienceBlock).toContainText('0 of 1 in place');

		const notApplicable = resilience!.controls.find((item) => item.status === 'not_applicable')!;
		await expect(page.getByTestId(`control-${resilience!.controls[0]!.slug}`)).toBeVisible();
		await expect(page.getByTestId(`control-${notApplicable.slug}`)).toHaveCount(0);
		await expect(page.getByText('Physical media handling')).toHaveCount(0);
		await expect(resilienceBlock.getByRole('row')).toHaveCount(2); // header + one control
	});

	test('each status is a pill with its word', async ({ page }) => {
		const [access, resilience] = seed!.controlGroups;
		await page.goto('/en/controls');
		const row = (slug: string) => page.getByTestId(`control-${slug}`);

		await expect(row(access!.controls[0]!.slug).locator('[data-tone="ok"]')).toHaveText('In place');
		await expect(row(access!.controls[1]!.slug).locator('[data-tone="warn"]')).toHaveText(
			'In progress'
		);
		await expect(row(resilience!.controls[0]!.slug).locator('[data-tone="neutral"]')).toHaveText(
			'Planned'
		);
		await expect(row(access!.controls[0]!.slug)).toContainText('Multi-factor authentication');
		await expect(row(access!.controls[0]!.slug)).toContainText(
			'All staff accounts require a second factor.'
		);
	});

	test('evidence links to the document row on the unfiltered page; an empty cell says so', async ({
		page
	}) => {
		const [access, resilience] = seed!.controlGroups;
		await page.goto('/en/controls');

		const block = page.getByTestId(`control-group-${access!.slug}`);
		await expect(block.getByRole('columnheader', { name: 'Evidence' })).toBeVisible();
		const link = page
			.getByTestId(`control-${access!.controls[0]!.slug}`)
			.getByRole('link', { name: 'ISO/IEC 27001 certificate' });
		await expect(link).toHaveAttribute(
			'href',
			`/en/documents#document-${seed!.documents.public.slug}`
		);
		await expect(
			page.getByTestId(`control-${access!.controls[1]!.slug}`).getByText('No document linked')
		).toHaveCount(1);

		await expect(page.getByTestId(`control-${access!.controls[1]!.slug}`)).not.toContainText('—');

		const other = page.getByTestId(`control-group-${resilience!.slug}`);
		await expect(other.getByRole('columnheader', { name: 'Evidence' })).toHaveCount(0);
		await expect(other.getByText('No document linked')).toHaveCount(0);

		await link.click();
		await expect(page).toHaveURL(
			new RegExp(`/en/documents#document-${seed!.documents.public.slug}$`)
		);
		await expect(page.locator(`#document-${seed!.documents.public.slug}`)).toBeInViewport();
	});

	test('never says monitored, on either page, in either language', async ({ page }) => {
		for (const path of ['/en/controls', '/de/controls', '/en/documents', '/de/documents']) {
			await page.goto(path);
			await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
			const text = (await page.locator('main').innerText()).toLowerCase();
			expect(text, path).not.toContain('monitored');
			expect(text, path).not.toContain('überwacht');
		}
	});

	test('reads in German', async ({ page }) => {
		await page.goto('/de/controls');
		await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sicherheitsmaßnahmen');
		await expect(page.getByTestId(`control-group-${seed!.controlGroups[0]!.slug}`)).toContainText(
			'1 von 2 umgesetzt'
		);
		await expect(
			page
				.getByTestId(`control-${seed!.controlGroups[0]!.controls[1]!.slug}`)
				.getByText('Kein Dokument verknüpft')
		).toHaveCount(1);
	});
});

test.describe('documents page, narrow', () => {
	test.use({ viewport: { width: 390, height: 844 } });

	test('the narrow copy carries the validity text, a dated update and the action', async ({
		page
	}) => {
		const { public: open, request } = seed!.documents;
		const validUntil = new Date(Date.now() + 30 * DAY);
		await db
			.update(documentFile)
			.set({ validFrom: new Date(Date.now() - 100 * DAY), validUntil })
			.where(eq(documentFile.id, open.fileId));
		try {
			await page.goto('/en/documents');
			const row = page.getByTestId(`document-${open.slug}`);
			await expect(row).toBeVisible();
			await expect(
				row.getByText(/^Valid until [A-Z][a-z]{2} \d{1,2}, \d{4}$/).filter({ visible: true })
			).toHaveCount(1);
			await expect(row.locator('time').filter({ visible: true })).toHaveAttribute(
				'datetime',
				/^\d{4}-/
			);
			await expect(page.getByTestId(`narrow-action-${request.slug}`)).toBeVisible();

			await page.goto('/de/documents');
			await expect(
				page.getByTestId(`narrow-action-${open.slug}`).getByRole('link')
			).toHaveAttribute('href', `/api/documents/${open.fileId}`);
		} finally {
			await db
				.update(documentFile)
				.set({ validFrom: null, validUntil: null })
				.where(eq(documentFile.id, open.fileId));
		}
	});
});

test.describe('subprocessors page', () => {
	test('names the page, describes it for search engines and links to the subscribe page', async ({
		page
	}) => {
		await page.goto('/en/subprocessors');
		await expect(page.getByRole('heading', { level: 1 })).toHaveText('Subprocessors');
		await expect(page.locator('meta[name="description"]')).toHaveAttribute(
			'content',
			'Third parties that process personal data on our behalf.'
		);
		await expect(page.getByRole('link', { name: 'Get notified of changes' })).toHaveAttribute(
			'href',
			'/en/subscribe'
		);
		await expect(page).toHaveTitle(/Subprocessors/);
	});

	test('current subprocessors sit in one register, in plain column words', async ({ page }) => {
		await page.goto('/en/subprocessors');
		const current = page.getByTestId('subprocessors-current');
		await expect(current.getByRole('table', { name: 'Current subprocessors' })).toBeVisible();
		await expect(current.getByRole('columnheader')).toHaveText([
			'Company',
			'Purpose',
			'Data categories',
			'Location'
		]);
		await expect(page.getByTestId('subprocessors-former')).toHaveCount(0);

		const row = page.getByTestId(`subprocessor-${seed!.subprocessors[0]!.slug}`);
		await expect(row).toContainText('Nordhost Cloud GmbH');
		await expect(row).toContainText('Hosting of the application and its database.');
		await expect(row).toContainText('Customer account data, shipment data');
		await expect(row).toContainText('Germany');
		await expect(row).toContainText('Frankfurt am Main');
		await expect(row).toContainText(/Since [A-Z][a-z]{2} \d{1,2}, \d{4}/);
		await expect(page.locator('main')).not.toContainText(
			/subprocessor-|\b(tier|slug|grant|scope)\b/i
		);
	});

	test('a former subprocessor moves under its own heading with the day it ended', async ({
		page
	}) => {
		const target = seed!.subprocessors[2]!;
		await db
			.update(subprocessor)
			.set({ endedAt: new Date(Date.now() - 10 * DAY) })
			.where(eq(subprocessor.id, target.id));
		try {
			await page.goto('/en/subprocessors');
			const former = page.getByTestId('subprocessors-former');
			await expect(former.getByRole('heading', { level: 2 })).toHaveText('Former subprocessors');
			await expect(former.getByRole('table', { name: 'Former subprocessors' })).toBeVisible();
			const row = former.getByTestId(`subprocessor-${target.slug}`);
			await expect(row).toContainText('Supportdesk B.V.');
			await expect(row).toContainText(/Until [A-Z][a-z]{2} \d{1,2}, \d{4}/);
			await expect(
				page.getByTestId('subprocessors-current').getByTestId(`subprocessor-${target.slug}`)
			).toHaveCount(0);
		} finally {
			await db.update(subprocessor).set({ endedAt: null }).where(eq(subprocessor.id, target.id));
		}
	});

	test('an agreement link is external, named in full and the column appears only with one', async ({
		page
	}) => {
		const target = seed!.subprocessors[0]!;
		await db
			.update(subprocessor)
			.set({ dpaUrl: 'https://nordhost.example/dpa' })
			.where(eq(subprocessor.id, target.id));
		try {
			await page.goto('/en/subprocessors');
			const row = page.getByTestId(`subprocessor-${target.slug}`);
			const link = row.getByRole('link', { name: /^Data processing agreement/ }).first();
			await expect(link).toHaveAttribute('href', 'https://nordhost.example/dpa');
			await expect(link).toHaveAttribute('rel', /noopener/);
			await expect(link).toHaveAttribute('target', '_blank');
			await expect(link).toHaveAccessibleName(/^Data processing agreement, Nordhost Cloud GmbH/);
			await expect(
				page.getByTestId('subprocessors-current').getByRole('columnheader')
			).toContainText(['Company', 'Purpose', 'Data categories', 'Location', 'Agreement']);
		} finally {
			await db.update(subprocessor).set({ dpaUrl: null }).where(eq(subprocessor.id, target.id));
		}
	});

	test.describe('narrow', () => {
		test.use({ viewport: { width: 390, height: 844 } });

		test('the first column carries what the hidden columns say', async ({ page }) => {
			await page.goto('/en/subprocessors');
			const row = page.getByTestId(`subprocessor-${seed!.subprocessors[0]!.slug}`);
			for (const text of [
				'Hosting of the application and its database.',
				'Customer account data, shipment data',
				'Germany',
				'Frankfurt am Main'
			]) {
				await expect(row.getByText(text).filter({ visible: true })).toHaveCount(1);
			}
			const overflow = await page.evaluate(
				() => document.documentElement.scrollWidth - document.documentElement.clientWidth
			);
			expect(overflow).toBeLessThanOrEqual(0);
		});
	});

	test('reads in German with country names in German', async ({ page }) => {
		await page.goto('/de/subprocessors');
		await expect(page.getByRole('heading', { level: 1 })).toHaveText('Unterauftragsverarbeiter');
		const row = page.getByTestId(`subprocessor-${seed!.subprocessors[1]!.slug}`);
		await expect(row).toContainText('Irland');
		await expect(row).toContainText('Versand transaktionaler E-Mails.');
		await expect(row).toContainText(/Seit \d{2}\.\d{2}\.\d{4}/);
	});
});

test.describe('questions page', () => {
	test('names the page; the contact sentence appears only with a contact address', async ({
		page
	}) => {
		await page.goto('/en/faq');
		await expect(page.getByRole('heading', { level: 1 })).toHaveText('FAQ');
		const contact = page.getByTestId('faq-contact');
		await expect(contact).toHaveCount(0);

		await withBranding(db, { contactEmail: 'trust@nordwind.example' }, async () => {
			await page.goto('/en/faq');
			await expect(contact).toHaveText('Missing a question? Contact us.');
			await expect(contact.getByRole('link', { name: 'Contact us' })).toHaveAttribute(
				'href',
				'mailto:trust@nordwind.example'
			);
		});
	});

	test('every public answer is a disclosure whose summary is the question; the internal one is absent', async ({
		page
	}) => {
		await page.goto('/en/faq');
		const slugs = seed!.answers.publicSlugs;
		expect(slugs).toHaveLength(4);
		for (const slug of slugs) {
			const item = page.getByTestId(`answer-${slug}`);
			await expect(item).toBeVisible();
			expect(await item.evaluate((el) => el.tagName)).toBe('DETAILS');
			await expect(item).toHaveAttribute('id', `question-${slug}`);
			expect(await item.locator('summary').count()).toBe(1);
		}
		await expect(page.locator('details')).toHaveCount(4);
		await expect(page.getByText('Who is on call for incidents?')).toHaveCount(0);
		await expect(page.getByText('internal runbook')).toHaveCount(0);

		const first = page.getByTestId(`answer-${slugs[0]}`);
		await expect(first.locator('summary')).toHaveText('Is customer data encrypted?');
		await expect(first.getByText('AES-256')).toBeHidden();
	});

	test('a summary opens and closes from the keyboard', async ({ page }) => {
		await page.goto('/en/faq');
		const item = page.getByTestId(`answer-${seed!.answers.publicSlugs[1]}`);
		const summary = item.locator('summary');
		await summary.focus();
		await page.keyboard.press('Enter');
		await expect(item).toHaveJSProperty('open', true);
		await expect(item.getByText('In data centres in Germany.')).toBeVisible();
		await page.keyboard.press('Space');
		await expect(item).toHaveJSProperty('open', false);
	});

	test('a fragment naming a question opens it', async ({ page }) => {
		const slug = seed!.answers.publicSlugs[2]!;
		await page.goto(`/en/faq#question-${slug}`);
		const item = page.getByTestId(`answer-${slug}`);
		await expect(item).toHaveJSProperty('open', true);
		await expect(item.getByText('within 48 hours of confirmation')).toBeVisible();
		await expect(page.getByTestId(`answer-${seed!.answers.publicSlugs[0]}`)).toHaveJSProperty(
			'open',
			false
		);
	});

	test('in print every answer is readable', async ({ page }) => {
		await page.goto('/en/faq');
		await expect(page.getByTestId(`answer-${seed!.answers.publicSlugs[0]}`)).toBeVisible();
		await page.emulateMedia({ media: 'print' });
		for (const text of [
			'at rest with AES-256',
			'In data centres in Germany',
			'within 48 hours of confirmation',
			'Yearly, by an independent firm'
		]) {
			await expect(page.getByText(text)).toBeVisible();
		}
	});

	test('a heading named only in another language says so', async ({ page }) => {
		const categoryId = await insertAnswerCategory(db, 'nur-deutsch', {
			slug: 'nur-deutsch',
			position: 99,
			names: { de: 'Nur auf Deutsch' }
		});
		try {
			const [item] = await db
				.insert(answerTable)
				.values({
					slug: 'nur-deutsch-frage',
					categoryId,
					published: true,
					tier: 'public'
				})
				.returning({ id: answerTable.id });
			await setAnswerTranslation(db, item!.id, 'en', {
				question: 'Is this heading translated?',
				answer: 'Not yet.'
			});

			await page.goto('/en/faq');
			const heading = page.getByTestId('faq-category-nur-deutsch').getByRole('heading');
			await expect(heading).toContainText('Nur auf Deutsch');
			await expect(heading.getByText('Nur auf Deutsch', { exact: true })).toHaveAttribute(
				'lang',
				'de'
			);
			const notice = heading.getByTestId('fallback-notice');
			await expect(notice).toHaveText('Only available in German.');
			expect(
				await notice.evaluate((node) => node.closest('[lang]')?.getAttribute('lang')),
				'the notice is read in the language of the page'
			).toBe('en');
		} finally {
			await deleteAnswerCategories(db, [categoryId]);
		}
	});

	test('reads in German', async ({ page }) => {
		await page.goto('/de/faq');
		await expect(page.getByRole('heading', { level: 1 })).toHaveText('Häufige Fragen');
		await expect(
			page.getByTestId(`answer-${seed!.answers.publicSlugs[0]}`).locator('summary')
		).toHaveText('Werden Kundendaten verschlüsselt?');
	});
});

test.describe('updates page', () => {
	test('lists the updates newest first as a dated list with the kind in words', async ({
		page
	}) => {
		await page.goto('/en/updates');
		await expect(page.getByRole('heading', { level: 1 })).toHaveText('Updates');
		await expect(
			page.getByRole('main').getByRole('link', { name: 'Subscribe', exact: true })
		).toHaveAttribute('href', '/en/subscribe');

		const entries = page.locator('ol > li > article');
		await expect(entries).toHaveCount(4);
		await expect(entries.getByRole('heading', { level: 2 })).toHaveText([
			'Penetration test summary 2026 published',
			'Supportdesk added as a subprocessor',
			'ISO/IEC 27001 certificate renewed',
			'Retirement of TLS 1.1'
		]);
		await expect(entries.locator('[data-tone="neutral"]')).toHaveText([
			'Document',
			'Subprocessor',
			'Certification',
			'Security advisory'
		]);
		await expect(entries.locator('time').first()).toHaveAttribute('datetime', /^\d{4}-/);
		await expect(entries.locator('time').first()).toHaveText(/^[A-Z][a-z]{2} \d{1,2}, \d{4}$/);
	});

	test('each entry has an anchor id, its test id and its full body', async ({ page }) => {
		await page.goto('/en/updates');
		for (const update of seed!.updates) {
			const entry = page.getByTestId(`update-${update.slug}`);
			await expect(entry).toHaveAttribute('id', `update-${update.slug}`);
		}
		await expect(page.getByTestId(`update-${seed!.updates[1]!.slug}`)).toContainText(
			'Supportdesk B.V. now handles our customer support ticketing.'
		);
	});

	test('reads in German with German dates', async ({ page }) => {
		await page.goto('/de/updates');
		await expect(page.getByRole('heading', { level: 1 })).toHaveText('Neuigkeiten');
		await expect(page.locator('ol > li > article time').first()).toHaveText(
			/^\d{2}\.\d{2}\.\d{4}$/
		);
		await expect(
			page.getByRole('main').getByRole('link', { name: 'Abonnieren', exact: true })
		).toBeVisible();
	});
});

test.describe('screenshots', { tag: '@shots' }, () => {
	async function shoot(page: Page, name: string, width: number, height: number, path: string) {
		await page.setViewportSize({ width, height });
		await page.goto(path);
		await page.evaluate(async () => {
			await document.fonts.ready;
		});
		await page.screenshot({ path: `screenshots/portal/${name}.png`, fullPage: true });
		const overflow = await page.evaluate(
			() => document.documentElement.scrollWidth - document.documentElement.clientWidth
		);
		expect(overflow, `${name} scrolls horizontally`).toBeLessThanOrEqual(0);
	}

	for (const scheme of ['light', 'dark'] as const) {
		for (const [width, height] of [
			[1440, 900],
			[390, 844]
		] as const) {
			for (const target of ['documents', 'controls'] as const) {
				test(`${target} ${scheme} ${width}`, async ({ page }) => {
					await page.emulateMedia({ colorScheme: scheme });
					await shoot(page, `${target}-default-${scheme}-${width}`, width, height, `/en/${target}`);
				});
			}
		}
	}

	const PASS_TWO = [
		['subprocessors', '/en/subprocessors'],
		['faq', '/en/faq'],
		['updates', '/en/updates'],
		['subscribe', '/en/subscribe']
	] as const;
	const shots: [number, number, 'light' | 'dark'][] = [
		[1440, 900, 'light'],
		[390, 844, 'light'],
		[1440, 900, 'dark']
	];
	for (const [target, path] of PASS_TWO) {
		for (const [width, height, scheme] of shots) {
			test(`${target} ${scheme} ${width}`, async ({ page }) => {
				await page.emulateMedia({ colorScheme: scheme });
				const url = target === 'faq' ? `${path}#question-${seed!.answers.publicSlugs[1]}` : path;
				await shoot(page, `${target}-default-${scheme}-${width}`, width, height, url);
			});
		}
	}

	test('documents under the fixture theme, filtered', async ({ page }) => {
		await applyFixtureTheme(db);
		await page.emulateMedia({ colorScheme: 'light' });
		await shoot(page, 'documents-fixture-light-1440', 1440, 900, '/en/documents');
		await shoot(
			page,
			'documents-filtered-fixture-light-1440',
			1440,
			900,
			'/en/documents?access=request'
		);
	});
});

test.describe('llms.txt', () => {
	test('is the default language whatever the visitor prefers, cacheable and without a cookie', async ({
		request
	}) => {
		const [plain, english] = await Promise.all(
			['de', 'en'].map((language) =>
				request.get('/llms.txt', { headers: { 'accept-language': language }, maxRedirects: 0 })
			)
		);
		expect(plain!.status()).toBe(200);
		expect(plain!.headers()['content-type']).toBe('text/plain; charset=utf-8');
		expect(plain!.headers()['cache-control']).toBe(
			'public, max-age=0, s-maxage=60, must-revalidate'
		);
		expect(plain!.headers()['vary'] ?? '').not.toMatch(/accept-language/i);
		expect(plain!.headers()['set-cookie']).toBeUndefined();

		const body = await plain!.text();
		expect(await english!.text()).toBe(body);
		expect(body).toContain('## Dokumente');
		expect(body).toContain('/en/llms.txt)');
	});

	test('holds what the public pages hold, in words, and nothing else', async ({
		request,
		baseURL
	}) => {
		const { documents, answers } = seed!;
		const body = await (await request.get('/en/llms.txt')).text();
		for (const heading of ['Documents', 'Security controls', 'Subprocessors', 'FAQ', 'Updates']) {
			expect(body).toContain(`\n## ${heading}\n`);
		}
		expect(body).toContain(`[Download PDF](${baseURL}/api/documents/${documents.public.fileId})`);
		for (const gated of [documents.request, documents.nda]) {
			expect(body).toContain(`[Request access](${baseURL}/en/request?document=${gated.id})`);
			expect(body).not.toContain(gated.fileId);
		}
		expect(body).toContain(`#question-${answers.publicSlugs[0]}`);
		expect(body).not.toContain('Who is on call for incidents?');
		expect(body).toContain('In place.');
		expect(body).not.toMatch(/\b(in_progress|implemented|undefined|null)\b/);
	});

	test('leaves out a document that is a draft', async ({ request }) => {
		const { id, slug } = seed!.documents.request;
		const lists = async () => (await (await request.get('/en/llms.txt')).text()).includes(slug);
		expect(await lists()).toBe(true);
		await db.update(documentTable).set({ status: 'draft' }).where(eq(documentTable.id, id));
		try {
			expect(await lists()).toBe(false);
		} finally {
			await db.update(documentTable).set({ status: 'published' }).where(eq(documentTable.id, id));
		}
	});
});
