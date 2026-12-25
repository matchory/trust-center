import { eq, inArray, TransactionRollbackError } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { resolveAccess } from '../../src/lib/server/access/resolve';
import { normalizeQuestion } from '../../src/lib/answers/normalize';
import { agreementOwed } from '../../src/lib/server/access/agreements';
import { showsRestrictedAnswersSetting } from '../../src/lib/server/access/portal-settings';
import { setGrantTiers } from '../../src/lib/server/access/scope';
import { grantedAnswers } from '../../src/lib/server/access/your-answers';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	accessGrant,
	accessGrantDocument,
	accessGrantNda,
	accessGrantTier,
	answer,
	answerCategoryTranslation,
	answerTranslation,
	document,
	documentCategory,
	ndaAcceptance,
	ndaTemplate,
	ndaTemplateVersion,
	requester,
	setting
} from '../../src/lib/server/db/schema';
import { outstandingAgreements } from '../../src/lib/server/access/agreements';
import { recordAcceptance } from '../../src/lib/server/nda/acceptance';
import { defaultTemplateSetting } from '../../src/lib/server/nda/settings';
import { createVersion, publishVersion, setVersionBody } from '../../src/lib/server/nda/templates';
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
	const { groups } = await grantedAnswers(
		db,
		await resolveAccess(db, requesterId, { locales: LOCALES }),
		{ locale: 'en' }
	);
	return groups
		.flatMap((group) => group.answers)
		.map((item) => item.slug)
		.filter((slug) => slug.startsWith('ya-'));
}

const outstanding = async (on: Db = db) =>
	(
		await outstandingAgreements(on, await resolveAccess(on, requesterId, { locales: LOCALES }), {
			locale: 'de'
		})
	).map((row) => row.templateId);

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
		const { groups } = await grantedAnswers(
			db,
			await resolveAccess(db, requesterId, { locales: LOCALES }),
			{ locale: 'en' }
		);
		const item = groups.flatMap((group) => group.answers).find((row) => row.slug === 'ya-request');
		expect(item).toMatchObject({ translationLocale: 'de', isTranslationFallback: true });
	});

	it('shows nothing while the operator has not turned it on', async () => {
		await grantTiers('request', 'nda');
		await db.delete(setting).where(eq(setting.key, showsRestrictedAnswersSetting.key));

		expect([
			...(await resolveAccess(db, requesterId, { locales: LOCALES })).answers.keys()
		]).toEqual([]);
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

		expect([
			...(await resolveAccess(db, requesterId, { locales: LOCALES })).answers.keys()
		]).toEqual([]);
	});

	it('closes nda answers again when a new version of the agreement is in force', async () => {
		await grantTiers('nda');
		await accept();
		expect(await slugs()).toEqual(['ya-nda']);

		const { versionId } = await createVersion(db, agreement.templateId);
		for (const locale of LOCALES) await setVersionBody(db, versionId, locale, '# Newer\n\nBody.');
		await publishVersion(db, versionId, LOCALES);
		try {
			expect(await slugs()).toEqual([]);
			expect(await outstanding()).toEqual([agreement.templateId]);
		} finally {
			await db.delete(ndaTemplateVersion).where(eq(ndaTemplateVersion.id, versionId));
		}
	});

	it('opens nothing on a waiver whose own grant has ended', async () => {
		const ended = await grantTiers('nda');
		await db.insert(accessGrantNda).values({
			grantId: ended,
			ndaTemplateId: agreement.templateId,
			disposition: 'waived',
			reason: 'x'
		});
		await db.update(accessGrant).set({ revokedAt: new Date() }).where(eq(accessGrant.id, ended));
		await grantTiers('nda');

		expect(await slugs()).toEqual([]);
	});

	it('follows an answer that is withdrawn or moves to a tier the grant does not cover', async () => {
		await grantTiers('request');
		const change = (values: { published?: boolean; tier?: string }) =>
			db.update(answer).set(values).where(eq(answer.slug, 'ya-request'));

		try {
			await change({ tier: 'nda' });
			expect(await slugs()).toEqual([]);
			await change({ tier: 'request', published: false });
			expect(await slugs()).toEqual([]);
		} finally {
			await change({ tier: 'request', published: true });
		}
	});

	it('reports the tiers of the answers shown, not every tier that is open', async () => {
		await grantTiers('request', 'nda');
		await accept();
		const publish = (published: boolean) =>
			db.update(answer).set({ published }).where(eq(answer.slug, 'ya-nda'));

		await publish(false);
		try {
			expect(
				await grantedAnswers(db, await resolveAccess(db, requesterId, { locales: LOCALES }), {
					locale: 'en'
				})
			).toMatchObject({
				count: 1,
				tiers: ['request']
			});
		} finally {
			await publish(true);
		}
	});

	it('asks nobody to accept an agreement for an answer no page can show', async () => {
		await grantTiers('nda');
		const [row] = await db.select({ id: answer.id }).from(answer).where(eq(answer.slug, 'ya-nda'));
		let asked: string[] | undefined;
		const undone = db.transaction(async (tx) => {
			// The grant covers the tier's documents too, and another file can have left some here.
			await tx.update(document).set({ status: 'draft' }).where(eq(document.tier, 'nda'));
			expect(await outstanding(tx)).toEqual([agreement.templateId]);
			await tx.delete(answerTranslation).where(eq(answerTranslation.answerId, row!.id));
			asked = await outstanding(tx);
			tx.rollback();
		});
		await expect(undone).rejects.toThrow(TransactionRollbackError);
		expect(asked).toEqual([]);
	});

	it('asks for the agreement when the category is named only in a language that is switched off', async () => {
		await grantTiers('nda');
		const ofCategory = eq(answerCategoryTranslation.categoryId, categoryId);
		const names = await db.delete(answerCategoryTranslation).where(ofCategory).returning();
		await db.insert(answerCategoryTranslation).values({ categoryId, locale: 'fr', name: 'Nom' });
		try {
			expect(await outstanding()).toEqual([agreement.templateId]);
			await accept();
			expect(await slugs()).toEqual(['ya-nda']);
		} finally {
			await db.delete(answerCategoryTranslation).where(ofCategory);
			await db.insert(answerCategoryTranslation).values(names);
		}
	});

	it('still takes a second submit of the acceptance', async () => {
		await grantTiers('nda');
		await accept();

		expect(await agreementOwed(db, requesterId, agreement.templateId, { locales: LOCALES })).toBe(
			true
		);
		expect(await outstanding()).toEqual([]);
	});
});
