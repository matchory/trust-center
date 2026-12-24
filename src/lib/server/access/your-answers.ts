import { and, eq, exists, inArray, sql } from 'drizzle-orm';
import { GATED_TIERS, type GatedTier } from '../../content-types';
import { recordEvent } from '../audit';
import { getConfig } from '../config';
import {
	listRestrictedAnswers,
	restrictedAnswer,
	type PublicAnswerGroup
} from '../content/answers';
import { hasTranslation } from '../content/translated';
import {
	accessGrant,
	accessGrantNda,
	accessGrantTier,
	answer,
	answerCategoryTranslation,
	answerTranslation,
	requester
} from '../db/schema';
import { validAcceptance } from '../nda/acceptance';
import { acceptanceScopeSetting, defaultTemplateSetting } from '../nda/settings';
import { readSettings } from '../settings';
import { grantIsRunning } from './grants';
import { showsRestrictedAnswersSetting } from './portal-settings';
import type { Db } from '../db';

export interface AnswerAccess {
	tiers: GatedTier[];
	/** What the covered `nda` answers ask for unless waived, accepted or not, as `owedAgreements` does. */
	owed: string | null;
}

const CLOSED: AnswerAccess = { tiers: [], owed: null };

/** Whole tiers only: a grant for single documents or groups says nothing about answers. */
export async function answerAccess(db: Db, requesterId: string): Promise<AnswerAccess> {
	const [enabled, defaultTemplateId, scope] = await readSettings(db, [
		showsRestrictedAnswersSetting,
		defaultTemplateSetting,
		acceptanceScopeSetting
	]);
	if (!enabled) return CLOSED;

	const granted = await db
		.select({
			grantId: accessGrant.id,
			tier: accessGrantTier.tier,
			companyDomain: requester.companyDomain
		})
		.from(accessGrant)
		.innerJoin(accessGrantTier, eq(accessGrantTier.grantId, accessGrant.id))
		.innerJoin(requester, eq(requester.id, accessGrant.requesterId))
		.where(
			and(
				eq(accessGrant.requesterId, requesterId),
				grantIsRunning(),
				inArray(accessGrantTier.tier, [...GATED_TIERS])
			)
		);

	const tiers: GatedTier[] = granted.some((row) => row.tier === 'request') ? ['request'] : [];
	const nda = granted.filter((row) => row.tier === 'nda');
	const [first] = nda;
	// As for documents: with no default agreement there is nothing to accept, so nothing opens.
	if (!first || !defaultTemplateId) return { tiers, owed: null };

	const [waived] = await db
		.select({ grantId: accessGrantNda.grantId })
		.from(accessGrantNda)
		.where(
			and(
				inArray(
					accessGrantNda.grantId,
					nda.map((row) => row.grantId)
				),
				eq(accessGrantNda.ndaTemplateId, defaultTemplateId),
				eq(accessGrantNda.disposition, 'waived')
			)
		)
		.limit(1);

	if (waived) return { tiers: [...tiers, 'nda'], owed: null };

	const { locales } = getConfig();
	const [accepted, shown] = await Promise.all([
		validAcceptance(db, {
			requesterId,
			companyDomain: first.companyDomain,
			templateId: defaultTemplateId,
			scope,
			locales
		}),
		db.$count(
			answer,
			and(
				restrictedAnswer(['nda']),
				hasTranslation(answerTranslation.answerId, answer.id, locales),
				// In any language: the page falls back to whichever name there is.
				exists(
					db
						.select({ one: sql`1` })
						.from(answerCategoryTranslation)
						.where(eq(answerCategoryTranslation.categoryId, answer.categoryId))
				)
			)
		)
	]);
	return {
		tiers: accepted ? [...tiers, 'nda'] : tiers,
		owed: shown > 0 ? defaultTemplateId : null
	};
}

export async function grantedAnswers(
	db: Db,
	requesterId: string,
	options: { locale: string }
): Promise<{ groups: PublicAnswerGroup[]; tiers: GatedTier[]; count: number }> {
	const { tiers } = await answerAccess(db, requesterId);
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
): Promise<void> {
	await recordEvent(db, {
		action: 'requester.answers_viewed',
		actor: { type: 'requester', id: view.requesterId },
		subjectType: 'requester',
		ip: view.ip ?? undefined,
		ua: view.ua ?? undefined,
		meta: { answerCount: view.answerCount, locale: view.locale, tiers: view.tiers }
	});
}
