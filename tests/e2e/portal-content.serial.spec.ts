import { eq, inArray } from 'drizzle-orm';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	answer as answerTable,
	answerCategory,
	answerCategoryTranslation,
	answerTranslation,
	controlEvidence,
	document as documentTable,
	documentFile,
	subprocessor,
	updatePost
} from '../../src/lib/server/db/schema';
import { cleanupPortal, seedPortal, type PortalSeed } from '../helpers/portal';
import { applyFixtureTheme, resetTheme, withBranding } from '../helpers/theme';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
	throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");
}

// Serial: the cases count rows and assert on absence, and the shot block
// applies the global fixture theme. Everything seeded here is removed in
// afterAll. Later portal pages add their cases to this file.

let db: Db;
let closeDb: (() => Promise<void>) | undefined;
let seed: PortalSeed | undefined;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
	({ db, close: closeDb } = createDb(databaseUrl));
	seed = await seedPortal(db);
	// Multi-factor authentication cites the public certificate; the quarterly
	// review cites nothing, so one group row has a linked document and one has none.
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
	test('names the page and says how access works when something is restricted', async ({
		page
	}) => {
		await page.goto('/en/documents');
		await expect(page.getByRole('heading', { level: 1 })).toHaveText('Documents');
		await expect(page.getByTestId('documents-lead')).toHaveText(
			'Certificates, agreements, policies and reports. Public documents download straight away; for the others, request access once.'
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
		// The old page showed the size; it stays, beside the link.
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
			ndaRow.getByText('After NDA', { exact: true }).filter({ visible: true })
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
		await expect(filter.getByTestId('documents-filter-nda')).toHaveText('After NDA (1)');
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
		// The categories the other two documents sit in are left empty and dropped.
		await expect(page.locator('[data-testid^="category-"]')).toHaveCount(1);

		const nda = page.getByTestId('documents-filter-nda');
		await expect(nda).toHaveAttribute('aria-current', 'true');
		await expect(page.getByTestId('documents-filter-all')).not.toHaveAttribute('aria-current');
		// Clicking the active filter takes it off again; All clears the rest.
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
			// Nothing is restricted, so the page does not talk about requesting.
			await expect(page.getByTestId('documents-lead')).toHaveText(
				'Certificates, agreements, policies and reports.'
			);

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
		await expect(page.getByTestId('documents-lead')).toContainText(
			'für die übrigen fragen Sie einmal Zugang an'
		);
		await expect(page.getByRole('navigation', { name: 'Nach Zugang filtern' })).toBeVisible();
		await expect(page.getByTestId('documents-filter-all')).toHaveText('Alle');
		await expect(page.getByTestId('documents-filter-nda')).toHaveText('Nach NDA (1)');
		const publicRow = page.getByTestId(`document-${seed!.documents.public.slug}`);
		await expect(publicRow.locator('time').filter({ visible: true })).toHaveText(
			/^\d{2}\.\d{2}\.\d{4}$/
		);
		// Its only file is English and the default locale is German: the row is
		// awaited above, and then it offers no action of any kind.
		await expect(publicRow.getByRole('link')).toHaveCount(0);
		// The seeded file is English only and the default locale is German, so the
		// German page offers no download; the request link is what carries the verb.
		await expect(
			page
				.getByTestId(`document-${seed!.documents.request.slug}`)
				.getByRole('link', { name: /^Zugang anfragen, / })
		).toBeVisible();
	});
});

test.describe('security controls page', () => {
	test('names the page and explains the links', async ({ page }) => {
		await page.goto('/en/controls');
		await expect(page.getByRole('heading', { level: 1 })).toHaveText('Security controls');
		await expect(page.getByTestId('controls-lead')).toHaveText(
			'What we do to keep your data safe, in plain language. Where a control is backed by a document, it is linked.'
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

		// Four controls are seeded and one does not apply: it is neither shown nor counted.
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

		// No em dash stands in for nothing.
		await expect(page.getByTestId(`control-${access!.controls[1]!.slug}`)).not.toContainText('—');

		// A group where nothing is linked has no Evidence column at all.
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

	test('the narrow copy carries the validity text, a dated update and no empty action', async ({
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
			// A row with an action draws the narrow wrapper once.
			await expect(page.getByTestId(`narrow-action-${request.slug}`)).toBeVisible();

			await page.goto('/de/documents');
			await expect(page.getByTestId(`document-${open.slug}`)).toBeVisible();
			// English-only file under the German default: no action, so no wrapper.
			await expect(page.getByTestId(`narrow-action-${open.slug}`)).toHaveCount(0);
		} finally {
			await db
				.update(documentFile)
				.set({ validFrom: null, validUntil: null })
				.where(eq(documentFile.id, open.fileId));
		}
	});
});

test.describe('subprocessors page', () => {
	test('names the page, says what it lists and links to the subscribe page', async ({ page }) => {
		await page.goto('/en/subprocessors');
		await expect(page.getByRole('heading', { level: 1 })).toHaveText('Subprocessors');
		await expect(page.getByTestId('subprocessors-lead')).toHaveText(
			'The companies that process data on our behalf, what they do and where. Changes are posted under Updates.'
		);
		await expect(
			page.getByTestId('subprocessors-lead').getByRole('link', { name: 'Updates' })
		).toHaveAttribute('href', '/en/updates');
		await expect(page.getByRole('link', { name: 'Get told about changes' })).toHaveAttribute(
			'href',
			'/en/subscribe'
		);
		await expect(page).toHaveTitle(/Subprocessors/);
	});

	test('without an updates section the lead stops after its first sentence', async ({ page }) => {
		const originals = await db
			.select({ id: updatePost.id, publishedAt: updatePost.publishedAt })
			.from(updatePost)
			.where(
				inArray(
					updatePost.id,
					seed!.updates.map((item) => item.id)
				)
			);
		await db
			.update(updatePost)
			.set({ publishedAt: null })
			.where(
				inArray(
					updatePost.id,
					seed!.updates.map((item) => item.id)
				)
			);
		try {
			await page.goto('/en/subprocessors');
			await expect(page.getByTestId('subprocessors-lead')).toHaveText(
				'The companies that process data on our behalf, what they do and where.'
			);
		} finally {
			for (const item of originals) {
				await db
					.update(updatePost)
					.set({ publishedAt: item.publishedAt })
					.where(eq(updatePost.id, item.id));
			}
		}
	});

	test('current subprocessors sit in one register, in plain column words', async ({ page }) => {
		await page.goto('/en/subprocessors');
		const current = page.getByTestId('subprocessors-current');
		await expect(current.getByRole('table', { name: 'Current subprocessors' })).toBeVisible();
		await expect(current.getByRole('columnheader')).toHaveText([
			'Company',
			'What they do for us',
			'Data involved',
			'Where'
		]);
		await expect(page.getByTestId('subprocessors-former')).toHaveCount(0);

		const row = page.getByTestId(`subprocessor-${seed!.subprocessors[0]!.slug}`);
		await expect(row).toContainText('Nordhost Cloud GmbH');
		await expect(row).toContainText('Hosting of the application and its database.');
		await expect(row).toContainText('Customer account data, shipment data');
		await expect(row).toContainText('Germany');
		await expect(row).toContainText('Frankfurt am Main');
		await expect(row).toContainText(/Since [A-Z][a-z]{2} \d{1,2}, \d{4}/);
		// Nothing internal reaches the page.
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
			).toContainText(['Company', 'What they do for us', 'Data involved', 'Where', 'Agreement']);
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
		await expect(page.getByTestId('subprocessors-lead')).toHaveText(
			'Die Unternehmen, die in unserem Auftrag Daten verarbeiten – was sie tun und wo. Änderungen veröffentlichen wir unter Neuigkeiten.'
		);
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
		await expect(page.getByRole('heading', { level: 1 })).toHaveText('Questions');
		const lead = page.getByTestId('faq-lead');
		await expect(lead).toHaveText('Answers to what security questionnaires usually ask.');
		await expect(lead.getByRole('link')).toHaveCount(0);

		await withBranding(db, { contactEmail: 'trust@nordwind.example' }, async () => {
			await page.goto('/en/faq');
			await expect(lead).toHaveText(
				'Answers to what security questionnaires usually ask. If yours is not here, write to us.'
			);
			await expect(lead.getByRole('link', { name: 'write to us' })).toHaveAttribute(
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
		const [category] = await db
			.insert(answerCategory)
			.values({ slug: 'nur-deutsch', position: 99 })
			.returning({ id: answerCategory.id });
		try {
			await db
				.insert(answerCategoryTranslation)
				.values({ categoryId: category!.id, locale: 'de', name: 'Nur auf Deutsch' });
			const [item] = await db
				.insert(answerTable)
				.values({
					slug: 'nur-deutsch-frage',
					categoryId: category!.id,
					published: true,
					tier: 'public'
				})
				.returning({ id: answerTable.id });
			await db.insert(answerTranslation).values({
				answerId: item!.id,
				locale: 'en',
				question: 'Is this heading translated?',
				answer: 'Not yet.'
			});

			await page.goto('/en/faq');
			const heading = page.getByTestId('faq-category-nur-deutsch').getByRole('heading');
			await expect(heading).toContainText('Nur auf Deutsch');
			await expect(heading.getByTestId('fallback-notice')).toHaveAttribute('lang', 'de');
		} finally {
			await db.delete(answerTable).where(eq(answerTable.categoryId, category!.id));
			await db.delete(answerCategory).where(eq(answerCategory.id, category!.id));
		}
	});

	test('reads in German', async ({ page }) => {
		await page.goto('/de/faq');
		await expect(page.getByRole('heading', { level: 1 })).toHaveText('Fragen');
		await expect(page.getByTestId('faq-lead')).toContainText(
			'Antworten auf das, was Sicherheitsfragebögen üblicherweise abfragen.'
		);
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
		await expect(page.getByTestId('updates-lead')).toContainText(
			'Changes to documents, subprocessors and certifications, and security notices, newest first.'
		);
		await expect(page.getByRole('link', { name: 'Get these by email' })).toHaveAttribute(
			'href',
			'/en/subscribe'
		);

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
			'Advisory'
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
		await expect(page.getByTestId('updates-lead')).toContainText('neueste zuerst');
		await expect(page.locator('ol > li > article time').first()).toHaveText(
			/^\d{2}\.\d{2}\.\d{4}$/
		);
		await expect(
			page.getByRole('link', { name: 'Diese Neuigkeiten per E-Mail erhalten' })
		).toBeVisible();
	});
});

// Not a test: the two pages, compared by eye with the home page. Run on demand
// with SHOTS=1; `screenshots/` is git-ignored.
test.describe('screenshots', () => {
	test.skip(!process.env.SHOTS, 'set SHOTS=1 to capture');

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

	// The pages of the second content pass. Questions with the second answer
	// opened (by its fragment, as a result page will link it); the others as is.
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
