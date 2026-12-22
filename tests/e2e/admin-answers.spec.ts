import { eq } from 'drizzle-orm';
import JSZip from 'jszip';
import { expect, test } from './fixtures';
import { createDb, type Db } from '../../src/lib/server/db';
import { answer, answerGap, answerOutcome } from '../../src/lib/server/db/schema';
import { gotoAdmin, signInAsAdmin } from '../helpers/admin';
import { deleteAnswerCategories, insertAnswerCategory } from '../helpers/answers';

// Own slugs, no counts: the `app` project runs spec files in parallel on one
// database, so every assertion is about a row this file made.
const suffix = Date.now().toString(36);
const question = `Attention ${suffix}`;
const gapQuestion = `Do you encrypt backups ${suffix}?`;

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
	throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");
}

let db: Db;
let closeDb: () => Promise<void>;
const categories: string[] = [];

test.beforeAll(() => {
	({ db, close: closeDb } = createDb(databaseUrl));
});

test.afterAll(async () => {
	await db.delete(answerGap).where(eq(answerGap.question, gapQuestion));
	await deleteAnswerCategories(db, categories);
	await closeDb();
});

test('an answer nobody reviewed is listed to look at, and a gap can be answered or dismissed', async ({
	page
}) => {
	categories.push(
		await insertAnswerCategory(db, `attention-${suffix}`, { names: { en: `Attention ${suffix}` } })
	);
	await signInAsAdmin(page);

	await gotoAdmin(page, '/en/admin/faq/new');
	await page.getByTestId('answer-question').fill(question);
	await page.getByTestId('answer-answer').fill('Yes.');
	await page.getByTestId('answer-category').selectOption({ label: `Attention ${suffix}` });
	await page.getByTestId('save-bar-save').click();
	await expect(page).toHaveURL(/\/admin\/faq\/[0-9a-f-]{36}$/);

	// Carried from the answer editor's tasks: it had never been rendered in a
	// browser, so one element of every section it gained must be there.
	await expect(page.getByTestId('answer-state')).toContainText('not reviewed yet');
	await expect(page.getByTestId('answer-mark-reviewed')).toBeVisible();
	await expect(page.getByTestId('answer-auto-send')).toBeVisible();
	await expect(page.getByTestId('answer-variants')).toBeVisible();
	await expect(page.getByTestId('answer-variant-add')).toBeVisible();
	await expect(page.getByTestId('reference-add')).toBeVisible();
	await expect(page.getByTestId('answer-framework-ref-0')).toBeVisible();

	// The list holds 50 and the database is shared with every other spec, so the
	// answer is made to rank first: never reviewed, thin, uncited and rejected
	// every time it was offered is the highest attention an answer can have.
	const [created] = await db
		.select()
		.from(answer)
		.where(eq(answer.slug, `attention-${suffix}`));
	await db.insert(answerOutcome).values({
		answerId: created!.id,
		locale: 'en',
		question,
		normalized: question.toLowerCase(),
		outcome: 'rejected_answer',
		source: 'staff'
	});

	await gotoAdmin(page, '/en/admin/faq/attention');
	const row = page.getByTestId(`attention-answer-attention-${suffix}`);
	await expect(row).toBeVisible();
	await expect(row).toContainText(question);
	await expect(row).toContainText('not reviewed yet');

	const [gap] = await db
		.insert(answerGap)
		.values({ locale: 'en', question: gapQuestion, normalized: gapQuestion.toLowerCase() })
		.returning({ id: answerGap.id });
	await page.reload();
	const gapRow = page.getByTestId(`gap-${gap!.id}`);
	await expect(gapRow).toContainText(gapQuestion);

	// The gap is in English and the deployment's default is German: the form
	// carries the gap's question in English and asks for the default language
	// too, because the address is made from that one. Created through it.
	await gapRow.getByTestId('gap-write').click();
	await expect(page.getByTestId('answer-question-gap')).toHaveValue(gapQuestion);
	await page.getByTestId('answer-answer-gap').fill('Yes, encrypted.');
	await page.getByTestId('answer-question').fill(`Backups ${suffix}`);
	await page.getByTestId('answer-answer').fill('Ja, verschluesselt.');
	await page.getByTestId('answer-category').selectOption({ label: `Attention ${suffix}` });
	await page.getByTestId('save-bar-save').click();
	await expect(page).toHaveURL(/\/admin\/faq\/[0-9a-f-]{36}$/);

	await gotoAdmin(page, '/en/admin/faq/attention');
	await page.getByTestId(`gap-dismiss-${gap!.id}`).click();
	// Absence cannot fail; the dismissal arriving is what is asserted.
	await expect(page.getByTestId('gap-dismissed')).toBeVisible();
	expect(await db.select().from(answerGap).where(eq(answerGap.id, gap!.id))).toHaveLength(0);
});

/** The page is between a submit and the reload after it until this clears. */
const settled = (page: import('@playwright/test').Page) =>
	page.waitForFunction(() => !('submitting' in document.documentElement.dataset));

test('a questionnaire is previewed from its columns, then imported without choosing it again', async ({
	page
}) => {
	const categoryId = await insertAnswerCategory(db, `import-${suffix}`, {
		names: { en: `Import ${suffix}` }
	});
	await signInAsAdmin(page);

	const first = `Import first ${suffix}?`;
	const second = `Import second ${suffix}?`;
	// A title row and a header above two rows, the answer left of the question;
	// one cell with a quoted comma. English is not the deployment's default
	// locale, so the slug must come from these questions.
	const csv = `Past questionnaire,,\nNo.,Answer,Question\n1,"Yes, always.","${first}"\n2,No.,${second}\n`;
	const upload = { name: 'questionnaire.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) };

	try {
		await gotoAdmin(page, '/en/admin/faq/import');
		// Choosing the file is the preview: the columns are read and offered by
		// what they hold, with the header found and skipped.
		await page.getByTestId('import-file').setInputFiles(upload);
		await expect(page.getByTestId('import-question-column')).toHaveValue('C');
		await expect(page.getByTestId('import-answer-column')).toHaveValue('B');
		await expect(page.getByTestId('import-skip')).toHaveValue('2');
		await expect(
			page.getByTestId('import-question-column').locator('option', { hasText: 'C: Question' })
		).toHaveCount(1);
		await expect(page.getByTestId('import-sample')).toContainText(first);

		await page.getByTestId('import-category').selectOption({ label: `Import ${suffix}` });
		await settled(page);
		await expect(page.getByTestId('import-locale')).toHaveValue('en');
		await expect(page.getByTestId('import-created')).toHaveText('2 would be created');
		// The preview wrote nothing: its result has arrived, and the database
		// holds none of the rows it would make.
		expect(await db.select().from(answer).where(eq(answer.categoryId, categoryId))).toHaveLength(0);

		await expect(page.getByTestId('import-submit')).toHaveText('Import 2 drafts');
		await page.getByTestId('import-submit').click();
		await expect(page.getByTestId('import-created')).toHaveText('2 created');

		// Asking again reports what the library now holds instead of making twins.
		await page.getByTestId('import-preview').click();
		await expect(page.getByTestId('import-created')).toHaveText('0 would be created');
		await expect(page.getByTestId('import-duplicate')).toContainText(
			'2 skipped: already in the library with the same answer, or repeated in this file.'
		);
		await expect(page.getByTestId('import-submit')).toBeDisabled();

		// A question the library answers differently is named by the question, as
		// the list names it, not by the slug made from it.
		await page.getByTestId('import-file').setInputFiles({
			...upload,
			buffer: Buffer.from(csv.replace('Yes, always.', 'Sometimes.'))
		});
		await expect(page.getByTestId('import-conflicts')).toContainText(first);

		const drafts = await db.select().from(answer).where(eq(answer.categoryId, categoryId));
		expect(drafts).toHaveLength(2);
		expect(drafts.every((draft) => !draft.published && draft.tier === 'request')).toBe(true);

		await gotoAdmin(page, '/en/admin/faq');
		await page.getByTestId('faq-search').fill(`Import first ${suffix}`);
		const row = page.getByTestId(`faq-${drafts.find((d) => d.slug.includes('first'))!.id}`);
		await expect(row).toContainText(first);
		await expect(row).toContainText('Draft');
	} finally {
		await deleteAnswerCategories(db, [categoryId]);
	}
});

// An import is only of what was previewed. Enter in a field submits the form
// by its first button, the preview; a setting changed without a preview (as
// script may) is answered with a new preview, never imported.
test('Enter after changing a setting previews again and imports nothing', async ({ page }) => {
	const categoryId = await insertAnswerCategory(db, `enter-${suffix}`, {
		names: { en: `Enter ${suffix}` }
	});
	await signInAsAdmin(page);
	try {
		await gotoAdmin(page, '/en/admin/faq/import');
		await page.getByTestId('import-file').setInputFiles({
			name: 'questionnaire.csv',
			mimeType: 'text/csv',
			buffer: Buffer.from(`Question,Answer\nEnter one ${suffix}?,Yes.\nEnter two ${suffix}?,No.\n`)
		});
		await page.getByTestId('import-category').selectOption({ label: `Enter ${suffix}` });
		await settled(page);
		await expect(page.getByTestId('import-created')).toHaveText('2 would be created');

		await page.getByTestId('import-skip').fill('2');
		await page.getByTestId('import-skip').press('Enter');
		await settled(page);
		await expect(page.getByTestId('import-created')).toHaveText('1 would be created');
		expect(await db.select().from(answer).where(eq(answer.categoryId, categoryId))).toHaveLength(0);

		// Enter with nothing changed presses the form's hidden default button, and
		// that preview says it is on its way like any other.
		let answerPreview = () => {};
		const held = new Promise<void>((resolve) => (answerPreview = resolve));
		await page.route('**/faq/import?/preview', async (route) => {
			await held;
			await route.continue();
		});
		await page.getByTestId('import-skip').press('Enter');
		await expect(page.getByTestId('import-refreshing')).not.toBeEmpty();
		answerPreview();
		await settled(page);

		// Changed with no event the page hears, then imported: refused with a
		// fresh preview rather than importing rows nobody looked at.
		await page.getByTestId('import-skip').evaluate((input: HTMLInputElement) => {
			input.value = '0';
		});
		await page.getByTestId('import-submit').click();
		await expect(page.getByTestId('import-unconfirmed')).toBeVisible();
		// The header row is a row once nothing is skipped.
		await expect(page.getByTestId('import-created')).toHaveText('3 would be created');
		expect(await db.select().from(answer).where(eq(answer.categoryId, categoryId))).toHaveLength(0);
	} finally {
		await deleteAnswerCategories(db, [categoryId]);
	}
});

test('a workbook that unpacks past the bound is refused with that reason', async ({ page }) => {
	// Eleven megabytes of zeros deflate to a few kilobytes: the upload is small,
	// what it unpacks to is not, and that is what the page has to say.
	const zip = new JSZip();
	zip.file('xl/bomb.bin', Buffer.alloc(11 * 1024 * 1024), { compression: 'DEFLATE' });
	const buffer = await zip.generateAsync({ type: 'nodebuffer' });
	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin/faq/import');
	await page.getByTestId('import-file').setInputFiles({
		name: 'questionnaire.xlsx',
		mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
		buffer
	});
	await expect(page.getByTestId('import-file-error')).toContainText(
		'This workbook is too large once unpacked (over 10 MB).'
	);
});

test('a locale the deployment no longer offers is refused under the locale, not the file', async ({
	page
}) => {
	// Reachable without tampering: an operator who disables a language between
	// the page loading and the submit. Simulated by offering one nobody enabled.
	categories.push(
		await insertAnswerCategory(db, `locale-${suffix}`, { names: { en: `Locale ${suffix}` } })
	);
	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin/faq/import');
	await page.getByTestId('import-file').setInputFiles({
		name: 'questionnaire.csv',
		mimeType: 'text/csv',
		buffer: Buffer.from(`Question,Answer\nLocale ${suffix}?,Yes.\n`)
	});
	await page.getByTestId('import-category').selectOption({ label: `Locale ${suffix}` });
	await settled(page);
	await page.getByTestId('import-locale').evaluate((select: HTMLSelectElement) => {
		select.add(new Option('Klingon', 'tlh', true, true));
	});
	await page.getByTestId('import-preview').click();
	// The refusal arriving is what is asserted, under the field it is about.
	await expect(page.getByText('Choose one of the listed options.')).toBeVisible();
	await expect(page.getByTestId('import-file-error')).toHaveCount(0);
});
