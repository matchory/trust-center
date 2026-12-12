import { eq, like } from 'drizzle-orm';
import { expect, test } from './fixtures';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	answer,
	answerCategory,
	answerCategoryTranslation,
	answerGap,
	answerOutcome
} from '../../src/lib/server/db/schema';
import { gotoAdmin, signInAsAdmin } from '../helpers/admin';

// Own slugs, no counts: the `app` project runs spec files in parallel on one
// database, so every assertion is about a row this file made.
const suffix = Date.now().toString(36);
const categorySlug = `attention-${suffix}`;
const question = `Attention ${suffix}`;
const gapQuestion = `Do you encrypt backups ${suffix}?`;

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
	throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");
}

let db: Db;
let closeDb: () => Promise<void>;

test.beforeAll(() => {
	({ db, close: closeDb } = createDb(databaseUrl));
});

test.afterAll(async () => {
	await db.delete(answerGap).where(eq(answerGap.question, gapQuestion));
	// The answer before its category, which is RESTRICT while it holds one.
	await db.delete(answer).where(like(answer.slug, `%${suffix}%`));
	await db.delete(answerCategory).where(eq(answerCategory.slug, categorySlug));
	await closeDb();
});

test('an answer nobody reviewed is listed to look at, and a gap can be answered or dismissed', async ({
	page
}) => {
	const [category] = await db
		.insert(answerCategory)
		.values({ slug: categorySlug })
		.returning({ id: answerCategory.id });
	await db.insert(answerCategoryTranslation).values({
		categoryId: category!.id,
		locale: 'en',
		name: `Attention ${suffix}`
	});
	await signInAsAdmin(page);

	await gotoAdmin(page, '/en/admin/faq/new');
	await page.getByTestId('answer-question').fill(question);
	await page.getByTestId('answer-answer').fill('Yes.');
	await page.getByTestId('answer-category').selectOption({ label: `Attention ${suffix}` });
	await page.getByTestId('answer-create').click();
	await expect(page).toHaveURL(/\/admin\/faq\/[0-9a-f-]{36}$/);

	// Carried from the answer editor's tasks: it had never been rendered in a
	// browser, so one element of every section it gained must be there.
	await expect(page.getByTestId('answer-state')).toContainText('never reviewed');
	await expect(page.getByTestId('answer-mark-reviewed')).toBeVisible();
	await expect(page.getByTestId('answer-auto-send')).toBeVisible();
	await expect(page.getByTestId('answer-variants')).toBeVisible();
	await expect(page.getByTestId('answer-variant-add')).toBeVisible();
	await expect(page.getByTestId('answer-references')).toBeVisible();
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
	await expect(row).toContainText('never reviewed');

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
	await page.getByTestId('answer-create').click();
	await expect(page).toHaveURL(/\/admin\/faq\/[0-9a-f-]{36}$/);

	await gotoAdmin(page, '/en/admin/faq/attention');
	await page.getByTestId(`gap-dismiss-${gap!.id}`).click();
	// Absence cannot fail; the dismissal arriving is what is asserted.
	await expect(page.getByTestId('gap-dismissed')).toBeVisible();
	expect(await db.select().from(answerGap).where(eq(answerGap.id, gap!.id))).toHaveLength(0);
});
