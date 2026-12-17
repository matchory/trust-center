import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { normalizeQuestion } from '../../src/lib/answers/normalize';
import { searchLibrary } from '../../src/lib/server/content/answer-library';
import { schema, type Db } from '../../src/lib/server/db';
import {
	answer,
	answerCategory,
	answerFrameworkRef,
	answerOutcome,
	answerTranslation,
	answerVariant
} from '../../src/lib/server/db/schema';
import { insertAnswerCategory } from '../helpers/answers';
import { seedStaff } from '../setup/fixtures';

/**
 * The library search an agent runs for each questionnaire question. Every row
 * this file writes is removed by id in afterAll: the suite shares one database.
 */
let client: postgres.Sql;
let db: Db;
/** What Postgres said besides the result: a NOTICE here is a log line in production. */
const notices: string[] = [];
const answers: string[] = [];
const staff: string[] = [];
let categoryId: string;

const run = randomUUID().replace(/-/g, '').slice(0, 10);
/** A word no other row in the database contains, so a hit is this file's own. */
const token = (name: string) => `${name}${run}`;
/** Letters only, for a framework question number of this file's own. */
const letters = () =>
	Array.from({ length: 4 }, () => String.fromCharCode(65 + Math.floor(Math.random() * 26))).join(
		''
	);

type Text = Partial<Record<'en' | 'de' | 'fr', { question: string; answer: string }>>;

async function addAnswer(
	text: Text,
	options: { published?: boolean; reviewedAt?: Date | null } = {}
): Promise<string> {
	const [row] = await db
		.insert(answer)
		.values({
			slug: `search-lib-${randomUUID().slice(0, 12)}`,
			categoryId,
			published: options.published ?? true,
			tier: 'request',
			reviewedAt: options.reviewedAt ?? null
		})
		.returning({ id: answer.id });
	answers.push(row!.id);
	for (const [locale, value] of Object.entries(text)) {
		await db.insert(answerTranslation).values({ answerId: row!.id, locale, ...value });
	}
	return row!.id;
}

const search = (question: string, options: Partial<Parameters<typeof searchLibrary>[1]> = {}) =>
	searchLibrary(db, {
		question,
		locale: 'en',
		defaultLocale: 'en',
		limit: 20,
		publishedOnly: false,
		...options
	});

beforeAll(async () => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	client = postgres(url, {
		max: 2,
		onnotice: (notice) => notices.push(String(notice.message))
	});
	db = drizzle(client, { schema });
	categoryId = await insertAnswerCategory(db, 'answer-search');
});

afterAll(async () => {
	// Translations, variants, outcomes and mappings go with their answer (cascade).
	if (answers.length > 0) await db.delete(answer).where(inArray(answer.id, answers));
	// After the answers: a category that still holds one is RESTRICT.
	await db.delete(answerCategory).where(eq(answerCategory.id, categoryId));
	if (staff.length > 0) {
		await db.delete(schema.staffUser).where(inArray(schema.staffUser.id, staff));
	}
	await client.end();
});

describe('searchLibrary', () => {
	it('a long question finds its answer', async () => {
		const id = await addAnswer({
			en: {
				question: 'Is data encrypted at rest?',
				answer: 'Data is encrypted at rest with AES-256'
			}
		});

		const found = await search(
			'Please describe whether and how customer data stored in your systems, including backups and logs, is encrypted while at rest, and which algorithms you use'
		);

		expect(found[0]).toMatchObject({ answerId: id, matchedOn: 'text', locale: 'en' });
	});

	it('stems German: verschlüsseln finds Verschlüsselung', async () => {
		const id = await addAnswer({
			de: {
				question: `Wie schützen Sie gespeicherte Informationen ${token('de')}?`,
				answer: 'Alle Informationen liegen mit AES-256 Verschlüsselung vor.'
			}
		});

		const german = await search('verschlüsseln', { locale: 'de', defaultLocale: 'de' });
		expect(german.map((row) => row.answerId)).toContain(id);

		// The same words without the German configuration share no lexeme with the
		// text: what found it above is the stemmer, not the simple configuration.
		const unstemmed = await search('verschlüsseln', { locale: 'fr', defaultLocale: 'de' });
		expect(unstemmed.map((row) => row.answerId)).not.toContain(id);
	});

	it('puts the framework hit first, then the exact question', async () => {
		const question = `How is ${token('framework')} handled?`;
		const exact = await addAnswer({ en: { question, answer: 'By the book.' } });
		const mapped = await addAnswer({
			en: { question: 'Something else entirely', answer: 'Unrelated text.' }
		});
		const ref = `${letters()}-07`;
		await db.insert(answerFrameworkRef).values({ framework: 'hecvat', ref, answerId: mapped });

		const found = await search(question, { framework: { framework: 'hecvat', ref } });

		expect(found.slice(0, 2)).toMatchObject([
			{ answerId: mapped, matchedOn: 'framework' },
			{ answerId: exact, matchedOn: 'question' }
		]);
	});

	it('an exact variant beats a text match', async () => {
		const word = token('rotation');
		const variant = `How often do you rotate ${word} keys?`;
		const byVariant = await addAnswer({
			en: { question: 'Key management', answer: 'Yearly.' }
		});
		await db.insert(answerVariant).values({
			answerId: byVariant,
			locale: 'en',
			question: variant,
			normalized: normalizeQuestion(variant),
			source: 'staff'
		});
		const byText = await addAnswer({
			en: {
				question: `How often do you rotate ${word} keys, and how do you rotate ${word} keys?`,
				answer: `We rotate ${word} keys often.`
			}
		});

		const found = await search(`  how often do you ROTATE ${word} keys  `);

		expect(found.slice(0, 2)).toMatchObject([
			{ answerId: byVariant, matchedOn: 'variant' },
			{ answerId: byText, matchedOn: 'text' }
		]);
	});

	it('excludes an answer rejected for that question, and only for that question', async () => {
		const word = token('rejected');
		const rejected = `Do you scan ${word} containers?`;
		const id = await addAnswer({
			en: {
				question: `Do you scan ${word} images?`,
				answer: `We scan ${word} images and containers.`
			}
		});
		await db.insert(answerOutcome).values({
			answerId: id,
			locale: 'en',
			question: rejected,
			normalized: normalizeQuestion(rejected),
			outcome: 'rejected_match',
			source: 'staff'
		});

		expect((await search(rejected)).map((row) => row.answerId)).not.toContain(id);
		expect((await search(`Do you scan ${word} hosts?`)).map((row) => row.answerId)).toContain(id);
		// The pair is per locale: the same words asked in German are another question.
		expect(
			(await search(rejected, { locale: 'de', defaultLocale: 'en' })).map((row) => row.answerId)
		).toContain(id);
	});

	it("a buyer agent's rejected_match never excludes an answer", async () => {
		// Buyer-agent outcomes only ever affect ranking; unlinking a match is more than ranking.
		const word = token('buyer');
		const question = `Do you ${word} things?`;
		const id = await addAnswer({ en: { question, answer: 'We do.' } });
		await db.insert(answerOutcome).values({
			answerId: id,
			locale: 'en',
			question,
			normalized: normalizeQuestion(question),
			outcome: 'rejected_match',
			source: 'buyer_agent'
		});

		expect((await search(question)).map((row) => row.answerId)).toContain(id);
	});

	it('a framework-mapped answer with neither locale is still returned, in whatever it has', async () => {
		const id = await addAnswer({ fr: { question: 'Chiffrez-vous ?', answer: 'Oui.' } });
		const ref = `${letters()}-09`;
		await db.insert(answerFrameworkRef).values({ framework: 'hecvat', ref, answerId: id });

		const found = await search(token('nomatch'), {
			defaultLocale: 'de',
			framework: { framework: 'hecvat', ref }
		});

		expect(found).toMatchObject([
			{ answerId: id, matchedOn: 'framework', locale: 'fr', isFallback: true }
		]);
	});

	it('publishedOnly hides drafts', async () => {
		const word = token('draft');
		const id = await addAnswer(
			{ en: { question: `Is ${word} ready?`, answer: 'Not yet.' } },
			{ published: false }
		);

		expect((await search(word, { publishedOnly: true })).map((row) => row.answerId)).not.toContain(
			id
		);
		expect(await search(word)).toMatchObject([{ answerId: id, published: false }]);
	});

	it('breaks a tie by attention: the reviewed answer before the neglected one', async () => {
		const text = {
			en: { question: `What is ${token('tie')}?`, answer: 'The same answer, word for word.' }
		};
		const neglected = await addAnswer(text);
		const reviewed = await addAnswer(text, { reviewedAt: new Date() });

		const found = await search(text.en.question);

		// Both match the question exactly; other answers may follow on shared words.
		expect(found.slice(0, 2).map((row) => row.answerId)).toEqual([reviewed, neglected]);
		expect(found[0]!.state.attention).toBeLessThan(found[1]!.state.attention);
	});

	it('search survives hostile input', async () => {
		// Something to match against, so a query that reached @@ would be evaluated.
		await addAnswer({ en: { question: 'The and of?', answer: 'x and the of' } });

		// 2000 x is under the 2047 bytes Postgres refuses a word at; 2000 é is not.
		for (const question of ['?!.', 'the and of', 'a & ! b:*', 'x'.repeat(2000), 'é'.repeat(2000)]) {
			notices.length = 0;
			const found = await search(question);
			expect(Array.isArray(found)).toBe(true);
			expect(notices).toEqual([]);
		}
	});
});

describe('answers.search', () => {
	beforeAll(async () => {
		Object.assign(process.env, {
			DATABASE_URL: process.env.TEST_DATABASE_URL,
			BASE_URL: 'https://trust.example.com',
			LOCALES: 'de,en',
			DEFAULT_LOCALE: 'de',
			OIDC_ISSUER: 'https://idp.example.com',
			OIDC_CLIENT_ID: 'trust-center',
			OIDC_CLIENT_SECRET: 'secret',
			OIDC_ADMIN_GROUP: 'trust-center-admins',
			STORAGE_DIR: await mkdtemp(join(tmpdir(), 'answer-search-'))
		});
	});

	async function operation(name: string, staffId: string, input: unknown) {
		const { getOperation } = await import('../../src/lib/server/ops/registry');
		await import('../../src/lib/server/ops/index');
		const { runOperation } = await import('../../src/lib/server/ops/run');
		const op = getOperation(name);
		if (!op) throw new Error(`no operation ${name}`);
		return runOperation(
			op,
			{ kind: 'staff' as const, staffId, via: { kind: 'console' as const } },
			input,
			{
				locale: 'en'
			}
		);
	}

	it('stores a framework ref upper case and finds it by either case', async () => {
		const staffId = await seedStaff(db);
		staff.push(staffId);
		const id = await addAnswer({ en: { question: 'Key management?', answer: 'Yearly rotation.' } });
		const [row] = await db
			.select({ updatedAt: answer.updatedAt })
			.from(answer)
			.where(eq(answer.id, id));

		await operation('answers.set_framework_refs', staffId, {
			id,
			expectedUpdatedAt: row!.updatedAt.toISOString(),
			refs: [{ framework: 'caiq-v4', ref: 'ekm-01' }]
		});
		const stored = await db
			.select({ ref: answerFrameworkRef.ref })
			.from(answerFrameworkRef)
			.where(eq(answerFrameworkRef.answerId, id));
		expect(stored).toEqual([{ ref: 'EKM-01' }]);

		const found = (await operation('answers.search', staffId, {
			question: 'Unrelated words',
			locale: 'en',
			framework: { framework: 'caiq-v4', ref: 'ekm-01' }
		})) as { answerId: string; matchedOn: string; state: { attention: number } }[];
		expect(found[0]).toMatchObject({ answerId: id, matchedOn: 'framework' });
		expect(typeof found[0]!.state.attention).toBe('number');
		expect(found.length).toBeLessThanOrEqual(5);
	});

	it('refuses a locale that is not enabled', async () => {
		const staffId = await seedStaff(db);
		staff.push(staffId);
		await expect(
			operation('answers.search', staffId, { question: 'Anything?', locale: 'fr' })
		).rejects.toMatchObject({ code: 'invalid' });
	});
});
