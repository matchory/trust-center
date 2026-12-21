import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	answer,
	certification,
	documentCategory,
	subprocessor,
	updatePost,
	updatePostSubprocessor
} from '../../src/lib/server/db/schema';
import {
	createCertification,
	listPublicCertifications,
	setCertificationTranslation,
	updateCertification
} from '../../src/lib/server/content/certifications';
import {
	createCategory,
	createDocument,
	updateDocument
} from '../../src/lib/server/content/documents';
import {
	createAnswer,
	listPublicAnswers,
	setAnswerTranslation,
	updateAnswer
} from '../../src/lib/server/content/answers';
import {
	createUpdate,
	deleteUpdate,
	getUpdateForAdmin,
	listPublicUpdates,
	setUpdateSubprocessors,
	setUpdateTranslation,
	updateUpdate
} from '../../src/lib/server/content/updates';
import {
	createSubprocessor,
	deleteSubprocessor,
	getSubprocessorForAdmin,
	listPublicSubprocessors,
	setSubprocessorTranslation,
	updateSubprocessor
} from '../../src/lib/server/content/subprocessors';
import { deleteAnswerCategories, insertAnswerCategory } from '../helpers/answers';

let db: Db;
let close: () => Promise<void>;

beforeAll(() => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
});

afterAll(async () => {
	await close();
});

describe('certifications', () => {
	beforeEach(async () => {
		await db.delete(certification);
		await db.delete(documentCategory);
	});

	it('lists published certifications with scope and validity', async () => {
		const id = await createCertification(db, {
			slug: 'iso-27001',
			framework: 'ISO/IEC 27001:2022',
			issuer: 'TÜV Süd',
			validFrom: new Date('2025-04-01T00:00:00Z'),
			validUntil: new Date('2028-03-31T00:00:00Z'),
			certificateDocumentId: null
		});
		await setCertificationTranslation(db, id, 'de', { scope: 'Betrieb der Matchory-Plattform' });
		await updateCertification(db, id, { published: true });

		const items = await listPublicCertifications(db, { locale: 'de', defaultLocale: 'de' });

		expect(items).toHaveLength(1);
		expect(items[0]?.framework).toBe('ISO/IEC 27001:2022');
		expect(items[0]?.scope).toBe('Betrieb der Matchory-Plattform');
		expect(items[0]?.isScopeFallback).toBe(false);
	});

	it('hides an unpublished certification', async () => {
		const id = await createCertification(db, {
			slug: 'draft',
			framework: 'SOC 2',
			issuer: 'X',
			validFrom: null,
			validUntil: null,
			certificateDocumentId: null
		});
		await setCertificationTranslation(db, id, 'de', { scope: 'x' });

		expect(await listPublicCertifications(db, { locale: 'de', defaultLocale: 'de' })).toHaveLength(
			0
		);
	});

	it('does not link a certificate document that is not publicly visible', async () => {
		const categoryId = await createCategory(db, { slug: 'certs', position: 0 });
		const gated = await createDocument(db, { slug: 'iso-cert', categoryId, tier: 'request' });
		await updateDocument(db, gated, { status: 'published' });

		const id = await createCertification(db, {
			slug: 'iso-27001',
			framework: 'ISO/IEC 27001:2022',
			issuer: 'TÜV Süd',
			validFrom: null,
			validUntil: null,
			certificateDocumentId: gated
		});
		await setCertificationTranslation(db, id, 'de', { scope: 'x' });
		await updateCertification(db, id, { published: true });

		expect(
			(await listPublicCertifications(db, { locale: 'de', defaultLocale: 'de' }))[0]
				?.certificateFileId
		).toBeNull();
	});
});

describe('subprocessors', () => {
	beforeEach(async () => {
		await db.delete(subprocessor);
	});

	async function seed(overrides: Partial<{ endedAt: Date | null; published: boolean }> = {}) {
		const id = await createSubprocessor(db, {
			slug: 'hetzner',
			name: 'Hetzner Online GmbH',
			legalEntity: 'Hetzner Online GmbH',
			country: 'DE',
			region: 'EU',
			hostingProvider: null,
			dpaUrl: 'https://www.hetzner.com/dpa',
			startedAt: new Date('2023-01-01T00:00:00Z'),
			endedAt: overrides.endedAt ?? null
		});
		await setSubprocessorTranslation(db, id, 'de', {
			purpose: 'Hosting der Anwendung',
			dataCategories: 'Sämtliche Kundendaten'
		});
		await updateSubprocessor(db, id, { published: overrides.published ?? true });
		return id;
	}

	it('lists a current subprocessor with purpose and data categories', async () => {
		await seed();

		const { current, former } = await listPublicSubprocessors(db, {
			locale: 'de',
			defaultLocale: 'de'
		});

		expect(former).toHaveLength(0);
		expect(current[0]?.name).toBe('Hetzner Online GmbH');
		expect(current[0]?.purpose).toBe('Hosting der Anwendung');
		expect(current[0]?.country).toBe('DE');
	});

	it('moves an ended subprocessor to the former list rather than dropping it', async () => {
		await seed({ endedAt: new Date('2026-01-01T00:00:00Z') });

		const { current, former } = await listPublicSubprocessors(db, {
			locale: 'de',
			defaultLocale: 'de'
		});

		expect(current).toHaveLength(0);
		expect(former).toHaveLength(1);
	});

	it('hides an unpublished subprocessor entirely', async () => {
		await seed({ published: false });

		const { current, former } = await listPublicSubprocessors(db, {
			locale: 'de',
			defaultLocale: 'de'
		});

		expect([...current, ...former]).toHaveLength(0);
	});
});

describe('answers', () => {
	const categories: string[] = [];

	async function category(base: string, position: number, names: Record<string, string>) {
		const slug = `${base}-${crypto.randomUUID().slice(0, 8)}`;
		const id = await insertAnswerCategory(db, base, { slug, position, names });
		categories.push(id);
		return { id, slug };
	}

	// Every answer, not only this file's: the assertions read the whole FAQ.
	async function cleanup() {
		await db.delete(answer);
		await deleteAnswerCategories(db, categories.splice(0));
	}
	beforeEach(cleanup);
	afterAll(cleanup);

	it('groups public answers under their category, named in the reader’s locale', async () => {
		const infrastructure = await category('infrastructure', 1, {
			de: 'Infrastruktur',
			en: 'Infrastructure'
		});
		// Positioned first, and named only in the default locale: the English
		// reader gets the German heading, marked as a fallback.
		const general = await category('general', 0, { de: 'Allgemein' });

		const first = await createAnswer(db, {
			slug: 'where-hosted',
			categoryId: infrastructure.id,
			published: true,
			tier: 'public'
		});
		await setAnswerTranslation(db, first, 'de', {
			question: 'Wo werden die Daten gehostet?',
			answer: 'In Deutschland, bei Hetzner.'
		});
		const second = await createAnswer(db, {
			slug: 'who-we-are',
			categoryId: general.id,
			published: true,
			tier: 'public'
		});
		await setAnswerTranslation(db, second, 'de', { question: 'Wer?', answer: 'Wir.' });

		const groups = await listPublicAnswers(db, { locale: 'en', defaultLocale: 'de' });

		expect(groups.map(({ slug, name, isFallback }) => ({ slug, name, isFallback }))).toEqual([
			{ slug: general.slug, name: 'Allgemein', isFallback: true },
			{ slug: infrastructure.slug, name: 'Infrastructure', isFallback: false }
		]);
		expect(groups[1]?.answers.map((item) => item.question)).toEqual([
			'Wo werden die Daten gehostet?'
		]);
	});

	it('lists the answers of a category named only in another locale, under that name as a fallback', async () => {
		// Neither the reader's locale nor the default: search and presence count
		// the answer, so the page must not drop it for its heading.
		const elsewhere = await category('elsewhere', 0, { fr: 'Général' });
		const id = await createAnswer(db, {
			slug: 'named-elsewhere',
			categoryId: elsewhere.id,
			published: true,
			tier: 'public'
		});
		await setAnswerTranslation(db, id, 'de', { question: 'Wer?', answer: 'Wir.' });

		const groups = await listPublicAnswers(db, { locale: 'en', defaultLocale: 'de' });
		expect(
			groups.map(({ slug, name, nameLocale, isFallback, answers }) => ({
				slug,
				name,
				nameLocale,
				isFallback,
				answers: answers.map((item) => item.slug)
			}))
		).toEqual([
			{
				slug: elsewhere.slug,
				name: 'Général',
				nameLocale: 'fr',
				isFallback: true,
				answers: ['named-elsewhere']
			}
		]);
	});

	it('shows only what is published on the public tier', async () => {
		const { id: categoryId } = await category('general', 0, { de: 'Allgemein' });
		// Unpublished is the default; published on a gated tier is for those
		// granted it, never for the public page.
		const drafted = await createAnswer(db, { slug: 'secret', categoryId, tier: 'public' });
		const gated = await createAnswer(db, {
			slug: 'gated',
			categoryId,
			published: true,
			tier: 'request'
		});
		const shown = await createAnswer(db, { slug: 'shown', categoryId });
		await updateAnswer(db, shown, { published: true, tier: 'public' });
		for (const id of [drafted, gated, shown]) {
			await setAnswerTranslation(db, id, 'de', { question: 'Frage?', answer: 'Ja.' });
		}

		const groups = await listPublicAnswers(db, { locale: 'de', defaultLocale: 'de' });
		expect(groups.flatMap((group) => group.answers).map((item) => item.slug)).toEqual(['shown']);
	});
});

describe('updates', () => {
	beforeEach(async () => {
		await db.delete(updatePost);
	});

	it('lists published updates newest first', async () => {
		for (const [slug, when] of [
			['older', '2026-01-01T00:00:00Z'],
			['newer', '2026-06-01T00:00:00Z']
		] as const) {
			const id = await createUpdate(db, { slug, kind: 'advisory' });
			await setUpdateTranslation(db, id, 'de', { title: slug, body: 'Text' });
			await updateUpdate(db, id, { publishedAt: new Date(when) });
		}

		const posts = await listPublicUpdates(db, { locale: 'de', defaultLocale: 'de' });
		expect(posts.map((post) => post.slug)).toEqual(['newer', 'older']);
	});

	it('fills a limit with posts it can list, not with ones nobody translated', async () => {
		// The newest post has no German and no default-locale text, so it is not
		// listed. Limited after the fetch it would still take one of two places.
		for (const [slug, when, locale] of [
			['oldest', '2026-01-01T00:00:00Z', 'de'],
			['middle', '2026-03-01T00:00:00Z', 'de'],
			['untranslated', '2026-06-01T00:00:00Z', 'fr']
		] as const) {
			const id = await createUpdate(db, { slug, kind: 'advisory' });
			await setUpdateTranslation(db, id, locale, { title: slug, body: 'Text' });
			await updateUpdate(db, id, { publishedAt: new Date(when) });
		}

		const posts = await listPublicUpdates(db, { locale: 'de', defaultLocale: 'de', limit: 2 });
		expect(posts.map((post) => post.slug)).toEqual(['middle', 'oldest']);
	});

	it('hides an update with no publication date and one dated in the future', async () => {
		const unpublished = await createUpdate(db, { slug: 'draft', kind: 'advisory' });
		await setUpdateTranslation(db, unpublished, 'de', { title: 'Entwurf', body: 'x' });

		const scheduled = await createUpdate(db, { slug: 'scheduled', kind: 'advisory' });
		await setUpdateTranslation(db, scheduled, 'de', { title: 'Geplant', body: 'x' });
		await updateUpdate(db, scheduled, { publishedAt: new Date(Date.now() + 86_400_000) });

		expect(await listPublicUpdates(db, { locale: 'de', defaultLocale: 'de' })).toHaveLength(0);
	});
});

describe('update post subprocessor links', () => {
	it('replaces the set wholesale and reads it back', async () => {
		const stamp = `${Date.now()}`;
		const postId = await createUpdate(db, { slug: `link-${stamp}`, kind: 'subprocessor' });
		const first = await createSubprocessor(db, {
			slug: `sub-a-${stamp}`,
			name: 'A',
			legalEntity: 'A GmbH',
			country: 'DE',
			region: 'EU',
			hostingProvider: null,
			dpaUrl: null,
			startedAt: null,
			endedAt: null
		});
		const second = await createSubprocessor(db, {
			slug: `sub-b-${stamp}`,
			name: 'B',
			legalEntity: 'B GmbH',
			country: 'DE',
			region: 'EU',
			hostingProvider: null,
			dpaUrl: null,
			startedAt: null,
			endedAt: null
		});

		await setUpdateSubprocessors(db, postId, [
			{ id: first, direction: 'added' },
			{ id: second, direction: 'removed' }
		]);
		expect(
			(await getUpdateForAdmin(db, postId))?.subprocessors.sort((a, b) => a.id.localeCompare(b.id))
		).toEqual(
			[
				{ id: first, direction: 'added' },
				{ id: second, direction: 'removed' }
			].sort((a, b) => a.id.localeCompare(b.id))
		);

		// The form submits the complete set every time, so an empty selection
		// clears it — the same contract `setControlEvidence` already has.
		await setUpdateSubprocessors(db, postId, []);
		expect((await getUpdateForAdmin(db, postId))?.subprocessors).toEqual([]);

		await deleteUpdate(db, postId);
		await deleteSubprocessor(db, first);
		await deleteSubprocessor(db, second);
	});

	it('drops the link when the post is deleted', async () => {
		const stamp = `${Date.now()}-cascade`;
		const postId = await createUpdate(db, { slug: `link-${stamp}`, kind: 'subprocessor' });
		const subId = await createSubprocessor(db, {
			slug: `sub-${stamp}`,
			name: 'C',
			legalEntity: 'C GmbH',
			country: 'DE',
			region: 'EU',
			hostingProvider: null,
			dpaUrl: null,
			startedAt: null,
			endedAt: null
		});
		await setUpdateSubprocessors(db, postId, [{ id: subId, direction: 'added' }]);

		await deleteUpdate(db, postId);

		const rows = await db
			.select()
			.from(updatePostSubprocessor)
			.where(eq(updatePostSubprocessor.subprocessorId, subId));
		expect(rows).toHaveLength(0);

		await deleteSubprocessor(db, subId);
	});
});

describe('notice coverage', () => {
	// Rule 4 lives entirely in the covering-post query, not in `noticeCoverage`
	// itself — the predicate trusts whatever dates it's handed. If someone
	// later drops the query's live filter, only a test that goes through the
	// database (draft, then scheduled, then actually live) can catch it; a
	// unit test on the pure predicate never touches the query at all.
	it('clears the addition warning only once the covering post is live', async () => {
		const stamp = `${Date.now()}-coverage`;
		const subId = await createSubprocessor(db, {
			slug: `sub-${stamp}`,
			name: 'D',
			legalEntity: 'D GmbH',
			country: 'DE',
			region: 'EU',
			hostingProvider: null,
			dpaUrl: null,
			startedAt: new Date('2026-01-01T00:00:00Z'),
			endedAt: null
		});
		await updateSubprocessor(db, subId, { published: true });

		const postId = await createUpdate(db, { slug: `link-${stamp}`, kind: 'subprocessor' });
		await setUpdateSubprocessors(db, postId, [{ id: subId, direction: 'added' }]);

		// Draft: publishedAt is null, so nobody has been told anything yet.
		expect((await getSubprocessorForAdmin(db, subId))?.coverage).toBe('addition-unannounced');

		// Scheduled: publishedAt is set but in the future — still not live.
		await updateUpdate(db, postId, { publishedAt: new Date(Date.now() + 86_400_000) });
		expect((await getSubprocessorForAdmin(db, subId))?.coverage).toBe('addition-unannounced');

		// Live: publishedAt in the past.
		await updateUpdate(db, postId, { publishedAt: new Date('2026-02-01T00:00:00Z') });
		expect((await getSubprocessorForAdmin(db, subId))?.coverage).toBeNull();

		await deleteUpdate(db, postId);
		await deleteSubprocessor(db, subId);
	});

	// The direction is read from the link, not guessed from the date: a live
	// post before the start counts for the addition when it says it announces
	// one, and a live post naming the removal never clears the addition.
	it('counts a live post for the change it records, wherever its date falls', async () => {
		const stamp = `${Date.now()}-direction`;
		const subId = await createSubprocessor(db, {
			slug: `sub-${stamp}`,
			name: 'E',
			legalEntity: 'E GmbH',
			country: 'DE',
			region: 'EU',
			hostingProvider: null,
			dpaUrl: null,
			startedAt: new Date('2026-06-01T00:00:00Z'),
			endedAt: null
		});
		await updateSubprocessor(db, subId, { published: true });

		const postId = await createUpdate(db, {
			slug: `link-${stamp}`,
			kind: 'subprocessor',
			// Weeks before the start: advance notice.
			publishedAt: new Date('2026-05-01T00:00:00Z')
		});
		await setUpdateSubprocessors(db, postId, [{ id: subId, direction: 'removed' }]);
		expect((await getSubprocessorForAdmin(db, subId))?.coverage).toBe('addition-unannounced');

		await setUpdateSubprocessors(db, postId, [{ id: subId, direction: 'added' }]);
		expect((await getSubprocessorForAdmin(db, subId))?.coverage).toBeNull();

		// Ended: the addition's post does not cover the removal.
		await updateSubprocessor(db, subId, { endedAt: new Date('2026-07-01T00:00:00Z') });
		expect((await getSubprocessorForAdmin(db, subId))?.coverage).toBe('removal-unannounced');

		await deleteUpdate(db, postId);
		await deleteSubprocessor(db, subId);
	});
});
