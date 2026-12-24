import { eq, inArray } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { normalizeQuestion } from '../../src/lib/answers/normalize';
import { agreementOwed } from '../../src/lib/server/access/grants';
import { showsRestrictedAnswersSetting } from '../../src/lib/server/access/portal-settings';
import { setGrantTiers } from '../../src/lib/server/access/scope';
import { answerAccess, grantedAnswers } from '../../src/lib/server/access/your-answers';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	accessGrant,
	accessGrantDocument,
	accessGrantNda,
	accessGrantTier,
	answer,
	answerTranslation,
	document,
	documentCategory,
	ndaAcceptance,
	ndaTemplate,
	ndaTemplateVersion,
	requester,
	setting
} from '../../src/lib/server/db/schema';
import { outstandingAgreements, recordAcceptance } from '../../src/lib/server/nda/acceptance';
import { defaultTemplateSetting } from '../../src/lib/server/nda/settings';
import { deleteAnswerCategories, insertAnswerCategory } from '../helpers/answers';
import { useTestConfig } from '../helpers/config';
import {
	inDays,
	seedAgreement,
	seedDocument,
	seedGrant,
	seedInertGrant,
	seedRequester
} from '../setup/fixtures';

const LOCALES = ['de', 'en'];

let db: Db;
let close: () => Promise<void>;
let categoryId: string;
let agreement: Awaited<ReturnType<typeof seedAgreement>>;
let requesterId: string;

beforeAll(async () => {
	useTestConfig();
	({ db, close } = createDb(process.env.TEST_DATABASE_URL!));
	agreement = await seedAgreement(db, { slug: 'your-answers', locales: LOCALES });
	categoryId = await insertAnswerCategory(db, 'your-answers');
	for (const [slug, tier, published] of [
		['ya-public', 'public', true],
		['ya-request', 'request', true],
		['ya-nda', 'nda', true],
		['ya-draft', 'request', false]
	] as const) {
		const [row] = await db
			.insert(answer)
			.values({ slug, tier, published, categoryId })
			.returning({ id: answer.id });
		await db.insert(answerTranslation).values({
			answerId: row!.id,
			locale: 'de',
			question: `${slug}?`,
			normalized: normalizeQuestion(`${slug}?`),
			answer: slug
		});
	}
});

beforeEach(async () => {
	requesterId = await seedRequester(db);
	await showsRestrictedAnswersSetting.set(db, true);
	await defaultTemplateSetting.set(db, agreement.templateId);
});

afterEach(async () => {
	await db.delete(ndaAcceptance).where(eq(ndaAcceptance.requesterId, requesterId));
	await db.delete(accessGrant).where(eq(accessGrant.requesterId, requesterId));
	await db.delete(requester).where(eq(requester.id, requesterId));
	await db
		.delete(setting)
		.where(inArray(setting.key, [showsRestrictedAnswersSetting.key, defaultTemplateSetting.key]));
});

afterAll(async () => {
	await deleteAnswerCategories(db, [categoryId]);
	await db
		.delete(ndaTemplateVersion)
		.where(eq(ndaTemplateVersion.templateId, agreement.templateId));
	await db.delete(ndaTemplate).where(eq(ndaTemplate.id, agreement.templateId));
	await close();
});

async function grantTiers(...tiers: ('request' | 'nda')[]): Promise<string> {
	const grantId = await seedGrant(db, { requesterId });
	await setGrantTiers(db, grantId, tiers);
	return grantId;
}

async function slugs(): Promise<string[]> {
	const { groups } = await grantedAnswers(db, requesterId, { locale: 'en' });
	return groups
		.flatMap((group) => group.answers)
		.map((item) => item.slug)
		.filter((slug) => slug.startsWith('ya-'));
}

const outstanding = async () =>
	(await outstandingAgreements(db, requesterId, { locale: 'de' })).map((row) => row.templateId);

const accept = () =>
	recordAcceptance(db, {
		requesterId,
		versionId: agreement.versionId,
		typedName: 'A Person',
		sha256: agreement.sha256,
		ip: null,
		ua: null,
		locales: LOCALES
	});

describe('grantedAnswers', () => {
	it('shows a tier grant the published answers of that tier, the language fallback marked', async () => {
		await grantTiers('request');

		expect(await slugs()).toEqual(['ya-request']);
		const { groups } = await grantedAnswers(db, requesterId, { locale: 'en' });
		const item = groups.flatMap((group) => group.answers).find((row) => row.slug === 'ya-request');
		expect(item).toMatchObject({ translationLocale: 'de', isTranslationFallback: true });
	});

	it('shows nothing while the operator has not turned it on', async () => {
		await grantTiers('request', 'nda');
		await db.delete(setting).where(eq(setting.key, showsRestrictedAnswersSetting.key));

		expect(await answerAccess(db, requesterId)).toEqual({ tiers: [], owed: null });
	});

	it('shows nothing for a grant that names documents', async () => {
		const grantId = await seedGrant(db, { requesterId });
		const documentId = await seedDocument(db, { slug: 'ya-document', tier: 'request' });
		await db.insert(accessGrantDocument).values({ grantId, documentId });
		try {
			expect(await slugs()).toEqual([]);
		} finally {
			await db.delete(accessGrantDocument).where(eq(accessGrantDocument.grantId, grantId));
			const [row] = await db
				.delete(document)
				.where(eq(document.id, documentId))
				.returning({ categoryId: document.categoryId });
			await db.delete(documentCategory).where(eq(documentCategory.id, row!.categoryId));
		}
	});

	it('shows nothing for a lapsed, a revoked or a waiting grant, nor for somebody else’s', async () => {
		const lapsed = await seedGrant(db, { requesterId, expiresAt: inDays(-1) });
		const revoked = await grantTiers('request');
		await db.update(accessGrant).set({ revokedAt: new Date() }).where(eq(accessGrant.id, revoked));
		const waiting = await seedInertGrant(db, { requesterId, requires: [] });
		for (const id of [lapsed, waiting]) await setGrantTiers(db, id, ['request']);
		const other = await seedGrant(db);
		await setGrantTiers(db, other, ['request']);

		try {
			expect(await slugs()).toEqual([]);
		} finally {
			await db.delete(accessGrantTier).where(eq(accessGrantTier.grantId, other));
			const [row] = await db
				.delete(accessGrant)
				.where(eq(accessGrant.id, other))
				.returning({ requesterId: accessGrant.requesterId });
			await db.delete(requester).where(eq(requester.id, row!.requesterId));
		}
	});

	it('holds nda answers back until the default agreement is accepted, and asks for it', async () => {
		await grantTiers('request', 'nda');

		expect(await slugs()).toEqual(['ya-request']);
		expect(await outstanding()).toEqual([agreement.templateId]);
		expect(await agreementOwed(db, requesterId, agreement.templateId, { locales: LOCALES })).toBe(
			true
		);

		await accept();
		expect((await slugs()).sort()).toEqual(['ya-nda', 'ya-request']);
		expect(await outstanding()).toEqual([]);
	});

	it('asks nobody for an agreement whose grant covers no nda answers', async () => {
		await grantTiers('request');
		expect(await outstanding()).toEqual([]);
		expect(await agreementOwed(db, requesterId, agreement.templateId, { locales: LOCALES })).toBe(
			false
		);
	});

	it('opens nda answers on a waiver', async () => {
		const grantId = await grantTiers('nda');
		await db
			.insert(accessGrantNda)
			.values({ grantId, ndaTemplateId: agreement.templateId, disposition: 'waived', reason: 'x' });

		expect(await slugs()).toEqual(['ya-nda']);
		expect(await outstanding()).toEqual([]);
	});

	it('shows no nda answer with no default agreement configured', async () => {
		await grantTiers('nda');
		await accept();
		await db.delete(setting).where(eq(setting.key, defaultTemplateSetting.key));

		expect(await answerAccess(db, requesterId)).toEqual({ tiers: [], owed: null });
	});
});
