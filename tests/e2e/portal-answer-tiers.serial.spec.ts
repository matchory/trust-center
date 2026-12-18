import { randomUUID } from 'node:crypto';
import { expect, test } from './fixtures';
import { createDb, type Db } from '../../src/lib/server/db';
import { answer, answerTranslation } from '../../src/lib/server/db/schema';
import { cleanupAccess, seedAccess, signInAs, type AccessSeed } from '../helpers/access';
import { deleteAnswerCategories, insertAnswerCategory } from '../helpers/answers';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
	throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");
}

// Serial: publishes portal content and asserts absence. Only a published public answer is shown,
// whatever grant the reader holds; each answer carries its own word, so a leak names itself.

const WORDS = {
	public: 'lanternfjord',
	request: 'quillmarrow',
	nda: 'zephyrcask',
	draft: 'brindlewick'
} as const;

let db: Db;
let closeDb: (() => Promise<void>) | undefined;
let categoryId: string | undefined;
let access: AccessSeed | undefined;
const slugs: Record<keyof typeof WORDS, string> = { public: '', request: '', nda: '', draft: '' };

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
	({ db, close: closeDb } = createDb(databaseUrl));
	categoryId = await insertAnswerCategory(db, 'answer-tiers');

	const shapes: Record<keyof typeof WORDS, { published: boolean; tier: string }> = {
		public: { published: true, tier: 'public' },
		request: { published: true, tier: 'request' },
		nda: { published: true, tier: 'nda' },
		draft: { published: false, tier: 'public' }
	};
	for (const [key, shape] of Object.entries(shapes) as [
		keyof typeof WORDS,
		typeof shapes.public
	][]) {
		const [row] = await db
			.insert(answer)
			.values({ slug: `answer-tiers-${key}-${randomUUID().slice(0, 8)}`, categoryId, ...shape })
			.returning({ id: answer.id, slug: answer.slug });
		slugs[key] = row!.slug;
		await db.insert(answerTranslation).values(
			(['en', 'de'] as const).map((locale) => ({
				answerId: row!.id,
				locale,
				question: `Is the ${WORDS[key]} control in place?`,
				answer: `The ${WORDS[key]} control is in place.`
			}))
		);
	}

	// A requester with a live grant, for the gated portal.
	access = await seedAccess(db, { ready: 1, waiting: 0 });
});

test.afterAll(async () => {
	try {
		if (access) await cleanupAccess(db, access);
		if (categoryId) await deleteAnswerCategories(db, [categoryId]);
	} finally {
		await closeDb?.();
	}
});

test('only a published public answer reaches the questions page, search and the gated portal', async ({
	page,
	context
}) => {
	const hidden = [WORDS.request, WORDS.nda, WORDS.draft];

	// The public answer renders, so the absence of the others is not an error page.
	await page.goto('/en/faq');
	await expect(page.getByTestId(`answer-${slugs.public}`)).toBeVisible();
	const faq = await page.content();
	for (const word of hidden) expect(faq, word).not.toContain(word);

	// Search finds the public answer; for each of the others the empty result arrives.
	await page.goto(`/en/search?q=${WORDS.public}`);
	await expect(page.getByTestId('search-group-answer')).toBeVisible();
	for (const word of hidden) {
		await page.goto(`/en/search?q=${word}`);
		await expect(page.getByTestId('search-empty-message'), word).toBeVisible();
		expect(await page.content(), word).not.toContain(`The ${word} control`);
	}

	// Signed in with a grant, the gated portal and its data carry none of them.
	await signInAs(db, context, access!.requesterId, 'en');
	await page.goto('/en/access');
	await expect(page.getByTestId(`access-document-${access!.ready[0]!.slug}`)).toBeVisible();
	const portal = await page.content();
	const data = await (await page.request.get('/en/access/__data.json')).text();
	expect(data).toContain(access!.ready[0]!.slug);
	for (const word of [WORDS.public, ...hidden]) {
		expect(portal, word).not.toContain(word);
		expect(data, word).not.toContain(word);
	}
});
