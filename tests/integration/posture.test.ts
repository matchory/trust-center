import { eq, like } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	document,
	documentCategory,
	postureStatement,
	postureStatementTranslation
} from '../../src/lib/server/db/schema';
import {
	addDocumentFile,
	createCategory,
	createDocument,
	updateDocument
} from '../../src/lib/server/content/documents';
import {
	createPosture,
	listPublicPostureStatements,
	setPostureTranslation,
	updatePosture
} from '../../src/lib/server/content/posture';

let db: Db;
let close: () => Promise<void>;

// Every row this file creates is slugged with this prefix, so cleanup touches
// nothing another file in the shared database owns.
const prefix = `ps-${Date.now().toString(36)}`;
const opts = { locale: 'de', defaultLocale: 'de' };

beforeAll(() => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
});

afterEach(async () => {
	// Statements first: their document link is `set null`, but the translations
	// cascade from them, and the category cascades the documents.
	await db.delete(postureStatement).where(like(postureStatement.slug, `${prefix}%`));
	await db.delete(documentCategory).where(like(documentCategory.slug, `${prefix}%`));
});

afterAll(async () => {
	await close();
});

async function statement(
	slug: string,
	{
		position,
		...fields
	}: Partial<Parameters<typeof updatePosture>[2]> & { position?: number } = {},
	translations: Record<string, { label: string; statement: string }> = {
		de: { label: slug, statement: `Aussage ${slug}` }
	}
): Promise<string> {
	const id = await createPosture(db, { slug: `${prefix}-${slug}` });
	for (const [locale, values] of Object.entries(translations)) {
		await setPostureTranslation(db, id, locale, values);
	}
	await updatePosture(db, id, { published: true, ...fields });
	// The order is `posture.reorder`'s, which this data-level file does not
	// run: the position is set as a reorder would leave it.
	if (position !== undefined) {
		await db.update(postureStatement).set({ position }).where(eq(postureStatement.id, id));
	}
	return id;
}

/** Drizzle wraps the driver error; the constraint's name is on the cause. */
const violates = (constraint: string) => (error: unknown) =>
	(error as { cause?: { code?: string; constraint_name?: string } }).cause?.code === '23514' &&
	(error as { cause?: { constraint_name?: string } }).cause?.constraint_name === constraint;

const mine = <T extends { slug: string }>(items: T[]) =>
	items.filter((item) => item.slug.startsWith(prefix));

describe('posture statements', () => {
	it('returns at most six published statements, in position order', async () => {
		for (let index = 0; index < 7; index++) {
			// Descending positions, so a slug-ordered list would come back reversed.
			await statement(`s${index}`, { position: 7 - index });
		}

		const items = mine(await listPublicPostureStatements(db, opts));

		expect(items.map((item) => item.slug)).toEqual(
			[6, 5, 4, 3, 2, 1].map((index) => `${prefix}-s${index}`)
		);
	});

	it('does not publish a draft', async () => {
		await statement('draft', { published: false });

		expect(mine(await listPublicPostureStatements(db, opts))).toEqual([]);
	});

	it('returns no link for a statement whose document is a draft', async () => {
		const categoryId = await createCategory(db, { slug: `${prefix}-cat`, position: 0 });
		const draft = await createDocument(db, { slug: `${prefix}-draft`, categoryId });
		await statement('draftlink', { linkKind: 'document', linkDocumentId: draft });

		const [item] = mine(await listPublicPostureStatements(db, opts));

		expect(item?.link).toBeNull();
	});

	it('falls back to the default locale and says so', async () => {
		await statement('fallback');

		const [item] = mine(
			await listPublicPostureStatements(db, { locale: 'en', defaultLocale: 'de' })
		);

		expect(item?.statement).toBe('Aussage fallback');
		expect(item?.translationLocale).toBe('de');
		expect(item?.isTranslationFallback).toBe(true);
	});

	it('uses the requested locale when it exists', async () => {
		await statement(
			'both',
			{},
			{
				de: { label: 'Hosting', statement: 'Nur Deutschland.' },
				en: { label: 'Hosting', statement: 'Germany only.' }
			}
		);

		const [item] = mine(
			await listPublicPostureStatements(db, { locale: 'en', defaultLocale: 'de' })
		);

		expect(item?.statement).toBe('Germany only.');
		expect(item?.isTranslationFallback).toBe(false);
	});

	it.each(['public', 'request'] as const)(
		'returns the tier of a linked %s document, and its current file only when public',
		async (tier) => {
			const categoryId = await createCategory(db, { slug: `${prefix}-cat`, position: 0 });
			const doc = await createDocument(db, { slug: `${prefix}-doc`, categoryId, tier });
			await updateDocument(db, doc, { status: 'published' });
			const fileId = await addDocumentFile(db, {
				documentId: doc,
				locale: 'de',
				storageKey: `${prefix}-key`,
				sha256: 'a'.repeat(64),
				sizeBytes: 1,
				filename: 'x.pdf',
				contentType: 'application/pdf',
				validFrom: null,
				validUntil: null,
				uploadedByStaffId: null
			});
			await statement('doclink', { linkKind: 'document', linkDocumentId: doc });

			const [item] = mine(await listPublicPostureStatements(db, opts));

			// A gated file's id is not page data: the documents list withholds it too.
			expect(item?.link).toEqual({
				kind: 'document',
				documentId: doc,
				fileId: tier === 'public' ? fileId : null,
				tier
			});
		}
	);

	it("links the visitor's own file, else the default locale's", async () => {
		const categoryId = await createCategory(db, { slug: `${prefix}-cat`, position: 0 });
		const doc = await createDocument(db, { slug: `${prefix}-files`, categoryId });
		await updateDocument(db, doc, { status: 'published' });
		const file = (locale: string) =>
			addDocumentFile(db, {
				documentId: doc,
				locale,
				storageKey: `${prefix}-key-${locale}`,
				sha256: 'a'.repeat(64),
				sizeBytes: 1,
				filename: `${locale}.pdf`,
				contentType: 'application/pdf',
				validFrom: null,
				validUntil: null,
				uploadedByStaffId: null
			});
		const german = await file('de');
		await statement(
			'files',
			{ linkKind: 'document', linkDocumentId: doc },
			{
				de: { label: 'Bericht', statement: 'Aussage.' },
				en: { label: 'Report', statement: 'Statement.' }
			}
		);
		const linked = async (locale: string) =>
			mine(await listPublicPostureStatements(db, { locale, defaultLocale: 'de' }))[0]?.link;

		// No English file: the German one, as the documents list offers it.
		expect(await linked('en')).toMatchObject({ fileId: german });

		const english = await file('en');
		expect(await linked('en')).toMatchObject({ fileId: english });
		expect(await linked('de')).toMatchObject({ fileId: german });
	});

	it('returns a null file id for a published document with no file', async () => {
		const categoryId = await createCategory(db, { slug: `${prefix}-cat`, position: 0 });
		const doc = await createDocument(db, { slug: `${prefix}-nofile`, categoryId });
		await updateDocument(db, doc, { status: 'published' });
		await statement('nofile', { linkKind: 'document', linkDocumentId: doc });

		const [item] = mine(await listPublicPostureStatements(db, opts));

		expect(item?.link).toEqual({ kind: 'document', documentId: doc, fileId: null, tier: 'public' });
	});

	it('returns section and url links', async () => {
		await statement('section', { position: 1, linkKind: 'section', linkSection: 'faq' });
		await statement('url', {
			position: 2,
			linkKind: 'url',
			linkUrl: 'https://status.example.com'
		});

		const items = mine(await listPublicPostureStatements(db, opts));

		expect(items.map((item) => item.link)).toEqual([
			{ kind: 'section', section: 'faq' },
			{ kind: 'url', url: 'https://status.example.com' }
		]);
	});

	it('omits a statement with no translation in either locale', async () => {
		await statement('untranslated', {}, {});
		await statement('translated', { position: 1 });

		const items = mine(
			await listPublicPostureStatements(db, { locale: 'en', defaultLocale: 'de' })
		);

		expect(items.map((item) => item.slug)).toEqual([`${prefix}-translated`]);
	});

	it('does not let an untranslated statement take one of the six places', async () => {
		await statement('untranslated', { position: -1 }, {});
		for (let index = 0; index < 6; index++) await statement(`t${index}`, { position: index });

		expect(mine(await listPublicPostureStatements(db, opts))).toHaveLength(6);
	});

	it('deletes translations with their statement', async () => {
		const id = await statement('gone');
		await db.delete(postureStatement).where(eq(postureStatement.id, id));

		expect(
			await db
				.select()
				.from(postureStatementTranslation)
				.where(eq(postureStatementTranslation.statementId, id))
		).toEqual([]);
	});

	it('keeps a statement when its linked document is deleted', async () => {
		const categoryId = await createCategory(db, { slug: `${prefix}-cat`, position: 0 });
		const doc = await createDocument(db, { slug: `${prefix}-del`, categoryId });
		const id = await statement('keep', { linkKind: 'document', linkDocumentId: doc });
		await db.delete(document).where(eq(document.id, doc));

		const [row] = await db.select().from(postureStatement).where(eq(postureStatement.id, id));

		expect(row?.linkDocumentId).toBeNull();
		expect(row?.linkKind).toBe('document');
	});

	describe('database constraints', () => {
		it('rejects a url link with no url', async () => {
			const id = await createPosture(db, { slug: `${prefix}-bad` });

			await expect(updatePosture(db, id, { linkKind: 'url', linkUrl: null })).rejects.toSatisfy(
				violates('posture_statement_link_consistency_check')
			);
		});

		it('rejects a url on a link of another kind', async () => {
			const id = await createPosture(db, { slug: `${prefix}-bad` });

			await expect(
				updatePosture(db, id, {
					linkKind: 'section',
					linkSection: 'faq',
					linkUrl: 'https://a.example'
				})
			).rejects.toSatisfy(violates('posture_statement_link_consistency_check'));
		});

		it('rejects an unknown portal section', async () => {
			const id = await createPosture(db, { slug: `${prefix}-bad` });

			await expect(
				// @ts-expect-error the type forbids it; the database is the second line
				updatePosture(db, id, { linkKind: 'section', linkSection: 'nope' })
			).rejects.toSatisfy(violates('posture_statement_link_section_check'));
		});

		it('rejects a url that is not https', async () => {
			const id = await createPosture(db, { slug: `${prefix}-bad` });

			await expect(
				updatePosture(db, id, { linkKind: 'url', linkUrl: 'http://a.example' })
			).rejects.toSatisfy(violates('posture_statement_link_url_check'));
		});
	});
});
