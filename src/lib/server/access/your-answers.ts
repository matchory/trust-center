import { and, eq, inArray, type SQL } from 'drizzle-orm';
import { recordEvent } from '../audit';
import { getConfig } from '../config';
import { listRestrictedAnswers, type PublicAnswerGroup } from '../content/answers';
import { accessGrant, accessGrantTier, requester } from '../db/schema';
import { validAcceptance } from '../nda/acceptance';
import { unlessPurged } from '../identity/requester';
import { acceptanceScopeSetting } from '../nda/settings';
import { grantIsRunning, waivedAgreements } from './grants';
import { restrictedAnswers } from './restricted-answers';
import type { GatedTier } from '../../content-types';
import type { Db } from '../db';

/** Whole tiers only: a grant for single documents or groups says nothing about answers. */
async function openAnswers(db: Db, where: SQL | undefined): Promise<Map<GatedTier, number>> {
	const answers = await restrictedAnswers(db);
	if (answers.size === 0) return new Map();

	const granted = await db
		.select({
			grantId: accessGrant.id,
			tier: accessGrantTier.tier,
			requesterId: accessGrant.requesterId,
			companyDomain: requester.companyDomain
		})
		.from(accessGrant)
		.innerJoin(accessGrantTier, eq(accessGrantTier.grantId, accessGrant.id))
		.innerJoin(requester, eq(requester.id, accessGrant.requesterId))
		.where(and(where, grantIsRunning(), inArray(accessGrantTier.tier, [...answers.keys()])));

	const open = new Map<GatedTier, number>();
	for (const [tier, { count, templateId }] of answers) {
		const covering = granted.filter((row) => row.tier === tier);
		const [first] = covering;
		if (!first) continue;
		if (templateId) {
			const waived = await waivedAgreements(
				db,
				covering.map((row) => row.grantId)
			);
			const free =
				covering.some((row) => waived.has(`${row.grantId}:${templateId}`)) ||
				(await validAcceptance(db, {
					requesterId: first.requesterId,
					companyDomain: first.companyDomain,
					templateId,
					scope: await acceptanceScopeSetting.get(db),
					locales: getConfig().locales
				}));
			if (!free) continue;
		}
		open.set(tier, count);
	}
	return open;
}

/** The tiers whose answers this person can read now. */
export async function answerAccess(db: Db, requesterId: string): Promise<GatedTier[]> {
	return [...(await openAnswers(db, eq(accessGrant.requesterId, requesterId))).keys()];
}

export async function countGrantAnswers(db: Db, grantId: string): Promise<number> {
	const open = await openAnswers(db, eq(accessGrant.id, grantId));
	return [...open.values()].reduce((sum, count) => sum + count, 0);
}

export async function grantedAnswers(
	db: Db,
	requesterId: string,
	options: { locale: string }
): Promise<{ groups: PublicAnswerGroup[]; tiers: GatedTier[]; count: number }> {
	const tiers = await answerAccess(db, requesterId);
	const groups =
		tiers.length === 0
			? []
			: await listRestrictedAnswers(db, tiers, {
					locale: options.locale,
					defaultLocale: getConfig().defaultLocale
				});
	const answers = groups.flatMap((group) => group.answers);
	return {
		groups,
		tiers: tiers.filter((tier) => answers.some((item) => item.tier === tier)),
		count: answers.length
	};
}

export async function recordAnswersViewed(
	db: Db,
	view: {
		requesterId: string;
		ip: string | null;
		ua: string | null;
		answerCount: number;
		locale: string;
		tiers: GatedTier[];
	}
): Promise<boolean> {
	const recorded = await unlessPurged(db, view.requesterId, async (tx) => {
		await recordEvent(tx, {
			action: 'requester.answers_viewed',
			actor: { type: 'requester', id: view.requesterId },
			subjectType: 'requester',
			ip: view.ip ?? undefined,
			ua: view.ua ?? undefined,
			meta: { answerCount: view.answerCount, locale: view.locale, tiers: view.tiers }
		});
		return true;
	});
	return recorded ?? false;
}
