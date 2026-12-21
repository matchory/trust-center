import { randomUUID } from 'node:crypto';
import { inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { searchPortal } from '../../src/lib/server/content/search';
import { insertAnswerCategory } from '../helpers/answers';
import { schema, type Db } from '../../src/lib/server/db';
import {
	answer,
	answerCategory,
	answerTranslation,
	control,
	controlGroup,
	controlGroupTranslation,
	controlTranslation,
	document,
	documentCategory,
	documentCategoryTranslation,
	documentTranslation,
	subprocessor,
	subprocessorTranslation,
	updatePost,
	updatePostTranslation
} from '../../src/lib/server/db/schema';

/**
 * Every row this file writes is recorded here and removed by id in afterAll: the
 * suite shares one database, so an unscoped delete would turn this file's
 * leftovers into another file's failure and the reverse.
 */
const made = {
	categories: [] as string[],
	documents: [] as string[],
	groups: [] as string[],
	answers: [] as string[],
	answerCategories: [] as string[],
	subprocessors: [] as string[],
	updates: [] as string[]
};

let sql: postgres.Sql;
let db: Db;
let logged: string[] = [];
/** What Postgres said besides the result: a NOTICE here is a log line in production. */
const notices: string[] = [];
let loggedParams: unknown[][] = [];

const run = randomUUID().replace(/-/g, '').slice(0, 10);
/** A word no other row in the database contains, so a hit is this file's own. */
const token = (name: string) => `${name}${run}`;

const search = (q: string, locale = 'en') => searchPortal(db, { q, locale, defaultLocale: 'en' });

type Pair = Partial<Record<'en' | 'de', string>>;

let categoryId: string;
let answerCategoryId: string;
let groupId: string;

async function addDocument(
	slugBase: string,
	options: {
		status?: string;
		tier?: string;
		title: Pair;
		summary?: Pair;
	}
) {
	const [row] = await db
		.insert(document)
		.values({
			slug: `${slugBase}-${run}`,
			categoryId,
			status: options.status ?? 'published',
			tier: options.tier ?? 'public'
		})
		.returning({ id: document.id, slug: document.slug });
	made.documents.push(row!.id);
	for (const locale of ['en', 'de'] as const) {
		const title = options.title[locale];
		if (title === undefined) continue;
		await db.insert(documentTranslation).values({
			documentId: row!.id,
			locale,
			title,
			summary: options.summary?.[locale] ?? null
		});
	}
	return row!;
}

async function addControl(
	slugBase: string,
	options: { status?: string; published?: boolean; title: Pair; description?: Pair }
) {
	const [row] = await db
		.insert(control)
		.values({
			slug: `${slugBase}-${run}`,
			groupId,
			status: options.status ?? 'implemented',
			published: options.published ?? true
		})
		.returning({ id: control.id, slug: control.slug });
	for (const locale of ['en', 'de'] as const) {
		const title = options.title[locale];
		if (title === undefined) continue;
		await db.insert(controlTranslation).values({
			controlId: row!.id,
			locale,
			title,
			description: options.description?.[locale] ?? null
		});
	}
	return row!;
}

async function addAnswer(
	slugBase: string,
	options: { published: boolean; tier: 'public' | 'request'; q: Pair; a: Pair }
) {
	const [row] = await db
		.insert(answer)
		.values({
			slug: `${slugBase}-${run}`,
			categoryId: answerCategoryId,
			published: options.published,
			tier: options.tier
		})
		.returning({ id: answer.id, slug: answer.slug });
	made.answers.push(row!.id);
	for (const locale of ['en', 'de'] as const) {
		const question = options.q[locale];
		if (question === undefined) continue;
		await db.insert(answerTranslation).values({
			answerId: row!.id,
			locale,
			question,
			answer: options.a[locale] ?? ''
		});
	}
	return row!;
}

async function addSubprocessor(
	slugBase: string,
	options: { published: boolean; name: string; purpose: Pair; endedAt?: Date }
) {
	const [row] = await db
		.insert(subprocessor)
		.values({
			slug: `${slugBase}-${run}`,
			name: options.name,
			legalEntity: options.name,
			country: 'DE',
			region: 'Frankfurt',
			published: options.published,
			endedAt: options.endedAt ?? null
		})
		.returning({ id: subprocessor.id, slug: subprocessor.slug });
	made.subprocessors.push(row!.id);
	for (const locale of ['en', 'de'] as const) {
		const purpose = options.purpose[locale];
		if (purpose === undefined) continue;
		await db
			.insert(subprocessorTranslation)
			.values({ subprocessorId: row!.id, locale, purpose, dataCategories: 'Contact details' });
	}
	return row!;
}

async function addUpdate(
	slugBase: string,
	options: { publishedAt: Date | null; title: Pair; body: Pair; kind?: string }
) {
	const [row] = await db
		.insert(updatePost)
		.values({
			slug: `${slugBase}-${run}`,
			kind: options.kind ?? 'advisory',
			publishedAt: options.publishedAt
		})
		.returning({ id: updatePost.id, slug: updatePost.slug });
	made.updates.push(row!.id);
	for (const locale of ['en', 'de'] as const) {
		const title = options.title[locale];
		if (title === undefined) continue;
		await db
			.insert(updatePostTranslation)
			.values({ postId: row!.id, locale, title, body: options.body[locale] ?? '' });
	}
	return row!;
}

beforeAll(async () => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	sql = postgres(url, { max: 2, onnotice: (notice) => notices.push(String(notice.message)) });
	db = drizzle(sql, {
		schema,
		logger: {
			logQuery: (query, params) => {
				logged.push(query);
				loggedParams.push(params);
			}
		}
	});

	const [category] = await db
		.insert(documentCategory)
		.values({ slug: `search-${run}` })
		.returning({ id: documentCategory.id });
	categoryId = category!.id;
	made.categories.push(categoryId);
	await db
		.insert(documentCategoryTranslation)
		.values({ categoryId, locale: 'en', name: 'Reports' });

	answerCategoryId = await insertAnswerCategory(db, `search-${run}`);
	made.answerCategories.push(answerCategoryId);

	const [group] = await db
		.insert(controlGroup)
		.values({ slug: `search-${run}` })
		.returning({ id: controlGroup.id });
	groupId = group!.id;
	made.groups.push(groupId);
	await db.insert(controlGroupTranslation).values({ groupId, locale: 'en', name: 'Access' });
});

afterAll(async () => {
	// Children go with their parents (cascade); parents are named explicitly.
	if (made.updates.length) await db.delete(updatePost).where(inArray(updatePost.id, made.updates));
	if (made.subprocessors.length) {
		await db.delete(subprocessor).where(inArray(subprocessor.id, made.subprocessors));
	}
	if (made.answers.length) await db.delete(answer).where(inArray(answer.id, made.answers));
	// After the answers: a category that still holds one is RESTRICT.
	if (made.answerCategories.length) {
		await db.delete(answerCategory).where(inArray(answerCategory.id, made.answerCategories));
	}
	if (made.groups.length)
		await db.delete(controlGroup).where(inArray(controlGroup.id, made.groups));
	if (made.documents.length) await db.delete(document).where(inArray(document.id, made.documents));
	if (made.categories.length) {
		await db.delete(documentCategory).where(inArray(documentCategory.id, made.categories));
	}
	await sql.end();
});

describe('hostile input', () => {
	const hostile = [
		"'",
		'%',
		':*',
		'<script>alert(1)</script>',
		'a'.repeat(500),
		'   ',
		'iso & | !',
		'\u0000',
		'\\',
		'a:*',
		'a | b',
		'!!',
		"it's",
		'x'.repeat(10_000),
		'ä',
		'\ud83d',
		'a\u0000b'
	];
	for (const q of hostile) {
		it(`does not throw for ${JSON.stringify(q.slice(0, 20))}`, async () => {
			await expect(search(q)).resolves.toBeDefined();
		});
	}

	it('does not touch the database for an empty query', async () => {
		logged = [];
		expect(await search('  \t\n ')).toEqual({ query: '', hits: [], truncated: false });
		expect(await search('\u0000')).toEqual({ query: '', hits: [], truncated: false });
		expect(logged).toHaveLength(0);
	});

	it('normalises: trims, collapses whitespace, cuts at 200 code points', async () => {
		expect((await search('  two \n  words\t')).query).toBe('two words');
		// 😀 is one code point and two UTF-16 units: a unit cut would split a pair.
		const cut = (await search('😀'.repeat(300))).query;
		expect(Array.from(cut)).toHaveLength(200);
		expect(cut).not.toMatch(/�/);
	});

	it('treats a query with no letters or digits as matching nothing, without a statement', async () => {
		logged = [];
		expect(await search('!!')).toEqual({ query: '!!', hits: [], truncated: false });
		expect(logged).toHaveLength(0);
	});
});

describe('what is public', () => {
	it('never returns a draft or archived document, an unpublished or gated answer, a scheduled update, an unpublished or unlisted subprocessor or a control that does not apply', async () => {
		const word = token('hidden');
		await addDocument('draft', { status: 'draft', title: { en: `Draft ${word}` } });
		await addDocument('archived', { status: 'archived', title: { en: `Archived ${word}` } });
		await addAnswer('internal', {
			published: false,
			tier: 'public',
			q: { en: `Internal ${word}?` },
			a: { en: 'No.' }
		});
		await addAnswer('gated', {
			published: true,
			tier: 'request',
			q: { en: `Gated ${word}?` },
			a: { en: 'Only on request.' }
		});
		await addUpdate('scheduled', {
			publishedAt: new Date(Date.now() + 86_400_000),
			title: { en: `Scheduled ${word}` },
			body: { en: 'Later.' }
		});
		await addUpdate('draft-update', {
			publishedAt: null,
			title: { en: `Unwritten ${word}` },
			body: { en: 'Never.' }
		});
		await addSubprocessor('unpublished', {
			published: false,
			name: `Unpublished ${word} GmbH`,
			purpose: { en: 'Hosting.' }
		});
		// Published, but with no texts the portal lists it nowhere.
		await addSubprocessor('untranslated', {
			published: true,
			name: `Untranslated ${word} GmbH`,
			purpose: {}
		});
		await addControl('na', {
			status: 'not_applicable',
			title: { en: `Not applicable ${word}` }
		});
		await addControl('unpublished-control', {
			published: false,
			title: { en: `Unpublished control ${word}` }
		});

		// Something that must be found proves the search ran at all: an empty
		// result for an absent row would otherwise pass for any broken query.
		await addDocument('visible', { title: { en: `Visible ${word}` } });

		const result = await search(word);
		expect(result.hits.map((hit) => hit.title)).toEqual([`Visible ${word}`]);
	});

	it('finds a document by its summary and a control, answer, subprocessor and update', async () => {
		const word = token('everywhere');
		const doc = await addDocument('doc', {
			title: { en: 'Report' },
			summary: { en: `About ${word}.` }
		});
		const ctl = await addControl('ctl', { title: { en: `Control ${word}` } });
		const ans = await addAnswer('ans', {
			published: true,
			tier: 'public',
			q: { en: 'Question?' },
			a: { en: `The answer mentions ${word}.` }
		});
		const sub = await addSubprocessor('sub', {
			published: true,
			name: 'Acme Hosting',
			purpose: { en: `Used for ${word}.` }
		});
		const former = await addSubprocessor('former', {
			published: true,
			name: `Former ${word}`,
			purpose: { en: 'Used once.' },
			endedAt: new Date(Date.now() - 86_400_000)
		});
		const post = await addUpdate('post', {
			publishedAt: new Date(Date.now() - 86_400_000),
			kind: 'certification',
			title: { en: 'Renewed' },
			body: { en: `Body about ${word}.` }
		});

		const { hits } = await search(word);
		const byKind = (kind: string) => hits.filter((hit) => hit.kind === kind);

		expect(byKind('document')).toMatchObject([
			{ id: doc.id, href: `/documents#document-${doc.slug}`, tier: 'public' }
		]);
		expect(byKind('control')).toMatchObject([
			{ id: ctl.id, href: `/controls#control-${ctl.slug}`, status: 'implemented' }
		]);
		expect(byKind('answer')).toMatchObject([
			{ id: ans.id, href: `/faq#question-${ans.slug}`, title: 'Question?' }
		]);
		expect(byKind('subprocessor').map((hit) => hit.id)).toEqual(
			expect.arrayContaining([sub.id, former.id])
		);
		expect(byKind('subprocessor').find((hit) => hit.id === sub.id)?.href).toBe(
			`/subprocessors#subprocessor-${sub.slug}`
		);
		expect(byKind('update')).toMatchObject([
			{ id: post.id, href: `/updates#update-${post.slug}`, updateKind: 'certification' }
		]);
		expect(byKind('update')[0]?.publishedAt).toBeInstanceOf(Date);
	});

	it('returns a restricted document with its tier', async () => {
		const word = token('restricted');
		await addDocument('nda', { tier: 'nda', title: { en: `Plan ${word}` } });
		await addDocument('req', { tier: 'request', title: { en: `Report ${word}` } });
		const { hits } = await search(word);
		expect(hits.map((hit) => hit.tier).sort()).toEqual(['nda', 'request']);
	});

	it('omits a document whose category has no name to show', async () => {
		const word = token('nameless');
		const [category] = await db
			.insert(documentCategory)
			.values({ slug: `nameless-${run}` })
			.returning({ id: documentCategory.id });
		made.categories.push(category!.id);
		const [row] = await db
			.insert(document)
			.values({ slug: `nameless-doc-${run}`, categoryId: category!.id, status: 'published' })
			.returning({ id: document.id });
		made.documents.push(row!.id);
		await db
			.insert(documentTranslation)
			.values({ documentId: row!.id, locale: 'en', title: `Nameless ${word}`, summary: null });
		await addDocument('named', { title: { en: `Named ${word}` } });

		expect((await search(word)).hits.map((hit) => hit.title)).toEqual([`Named ${word}`]);
	});
});

describe('matching', () => {
	// Postgres ignores a word over 2047 bytes with a NOTICE per row per search,
	// so one pasted blob in published content logged a line on every search.
	it('finds the rest of a text holding an over-long word, without a NOTICE', async () => {
		const word = token('blob');
		const doc = await addDocument('blob', {
			title: { en: 'Key material' },
			summary: { en: `About ${word}: ${'A'.repeat(3000)} and ${'é'.repeat(600)} end.` }
		});
		notices.length = 0;

		const { hits } = await search(word);

		expect(hits.map((hit) => hit.id)).toContain(doc.id);
		expect(notices).toEqual([]);
	});

	it('finds "Penetration test summary 2026" by the prefix "penetr"', async () => {
		const doc = await addDocument('pentest', {
			title: { en: `Penetration test summary 2026 ${token('pt')}` }
		});
		const { hits } = await search('penetr');
		expect(hits.map((hit) => hit.id)).toContain(doc.id);
	});

	it('reads the prefix as the last word of the query, not as a query of its own', async () => {
		const first = token('alpha');
		const last = token('omega');
		const both = await addDocument('prefix-both', { title: { en: `${first} then ${last}` } });
		const lastOnly = await addDocument('prefix-last', { title: { en: `Only ${last}` } });

		// Every word must be there; only the last may be unfinished.
		const ids = (await search(`${first} ${last.slice(0, -2)}`)).hits.map((hit) => hit.id);
		expect(ids).toContain(both.id);
		expect(ids).not.toContain(lastOnly.id);
	});

	it('does not turn an excluded word into a prefix that includes it', async () => {
		const kept = token('kept');
		const dropped = token('dropped');
		const wanted = await addDocument('exclude-wanted', { title: { en: `${kept} report` } });
		const unwanted = await addDocument('exclude-unwanted', {
			title: { en: `${kept} ${dropped}` }
		});

		const ids = (await search(`${kept} -${dropped}`)).hits.map((hit) => hit.id);
		expect(ids).toContain(wanted.id);
		expect(ids).not.toContain(unwanted.id);
	});

	it('matches nothing for a query that only excludes', async () => {
		const kept = token('negkept');
		await addDocument('negation', { title: { en: `${kept} report` } });

		// The row lacks the excluded word, so a bare negation would match it and
		// every other public row besides.
		expect((await search(kept)).hits).toHaveLength(1);
		expect((await search(`-${token('negabsent')}`)).hits).toEqual([]);
		expect((await search(`-${token('nega')} -${token('negb')}`)).hits).toEqual([]);
		expect((await search(`${token('negc')} or -${token('negd')}`)).hits).toEqual([]);
	});

	it('matches case-insensitively and ignores punctuation in the query', async () => {
		const word = token('Mixed');
		const doc = await addDocument('case', { title: { en: `Sheet ${word}` } });
		expect((await search(`  ${word.toUpperCase()}!! `)).hits.map((hit) => hit.id)).toContain(
			doc.id
		);
	});

	it('ranks a title match above a body-only match', async () => {
		const word = token('rank');
		const bodyOnly = await addDocument('rank-body', {
			title: { en: 'Annual report' },
			summary: { en: `The ${word} ${word} ${word} appears here, repeatedly: ${word}.` }
		});
		const inTitle = await addDocument('rank-title', {
			title: { en: `${word} policy` },
			summary: { en: 'Nothing else.' }
		});
		const ids = (await search(word)).hits.map((hit) => hit.id);
		expect(ids.indexOf(inTitle.id)).toBeGreaterThanOrEqual(0);
		expect(ids.indexOf(inTitle.id)).toBeLessThan(ids.indexOf(bodyOnly.id));
	});

	it('returns an excerpt around the match, as plain text', async () => {
		const word = token('excerpt');
		const filler = 'lorem ipsum dolor sit amet '.repeat(30);
		await addUpdate('excerpt', {
			publishedAt: new Date(Date.now() - 1000),
			title: { en: 'Notice' },
			body: { en: `${filler}\n\nThe **${word}** matters. <b>raw</b>\n\n${filler}` }
		});
		const [hit] = (await search(word)).hits;
		expect(hit?.excerpt).toContain(word);
		expect(hit?.excerpt).not.toContain('**');
		expect(hit?.excerpt).not.toContain('<b>');
		expect(Array.from(hit!.excerpt!).length).toBeLessThanOrEqual(175);
	});

	it('caps the result at 50 and says there were more', async () => {
		const word = token('many');
		for (let index = 0; index < 55; index++) {
			await addDocument(`many-${index}`, { title: { en: `Bulk ${word} ${index}` } });
		}
		const result = await search(word);
		expect(result.hits).toHaveLength(50);
		expect(result.truncated).toBe(true);
	});

	it('is not truncated at exactly 50', async () => {
		const word = token('fifty');
		for (let index = 0; index < 50; index++) {
			await addDocument(`fifty-${index}`, { title: { en: `Exact ${word} ${index}` } });
		}
		const result = await search(word);
		expect(result.hits).toHaveLength(50);
		expect(result.truncated).toBe(false);
	});
});

describe('locale', () => {
	it('finds the German title under de and does not mark it a fallback', async () => {
		const word = token('Notfall');
		const doc = await addDocument('de', {
			title: { en: 'Continuity plan', de: `${word}plan` }
		});
		const [hit] = (await search(`${word}plan`, 'de')).hits;
		expect(hit).toMatchObject({
			id: doc.id,
			title: `${word}plan`,
			isFallback: false,
			locale: 'de'
		});
	});

	it('does not search the other locale when the visitor has a translation', async () => {
		const word = token('onlyen');
		await addDocument('both', { title: { en: `English ${word}`, de: 'Deutscher Titel' } });
		expect((await search(word, 'de')).hits).toEqual([]);
	});

	it('finds an English-only row under de, once, marked as a fallback', async () => {
		const word = token('fallback');
		const doc = await addDocument('en-only', { title: { en: `English only ${word}` } });
		const { hits } = await search(word, 'de');
		expect(hits).toHaveLength(1);
		expect(hits[0]).toMatchObject({ id: doc.id, isFallback: true, locale: 'en' });
	});
});

describe('the statement', () => {
	it('issues exactly one SQL statement per call', async () => {
		await addDocument('one', { title: { en: `Single ${token('one')}` } });
		logged = [];
		await search(token('one'));
		expect(logged).toHaveLength(1);
	});

	// The CHECK constraint forbids inserting a tier the portal does not list, so
	// the widening this guards against (a new tier searchable before the page
	// lists it) cannot be staged with a row. It is pinned structurally instead:
	// the statement the search emitted must carry the page's tier condition, with
	// all three tiers bound.
	it('filters documents by the same tier condition as the documents page', async () => {
		logged = [];
		loggedParams = [];
		await search('anything');
		const clause = /"document"\."tier" in \(\$(\d+), \$(\d+), \$(\d+)\)/.exec(logged[0]!);
		expect(clause, 'the tier condition').not.toBeNull();
		// The values bound at exactly those positions, not anywhere in the list:
		// a tier name elsewhere in the statement would satisfy a bare toContain.
		const bound = clause!.slice(1).map((position) => loggedParams[0]![Number(position) - 1]);
		expect([...bound].sort()).toEqual(['nda', 'public', 'request']);
	});

	it('passes the visitor text only as a bound parameter', async () => {
		const marker = `zz${run}'; drop table document; --`;
		logged = [];
		await search(marker);
		expect(logged).toHaveLength(1);
		expect(logged[0]).not.toContain('drop table');
		expect(logged[0]).not.toContain(run);
	});
});
