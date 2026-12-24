import { and, eq, gt, inArray, isNull, sql } from 'drizzle-orm';
import { GATED_TIERS, type GatedTier } from '../../content-types';
import { recordEvent } from '../audit';
import { getConfig } from '../config';
import {
	listRestrictedAnswers,
	restrictedAnswer,
	type PublicAnswerGroup
} from '../content/answers';
import { accessGrant, accessGrantNda, accessGrantTier, answer, requester } from '../db/schema';
import { validAcceptance } from '../nda/acceptance';
import { acceptanceScopeSetting, defaultTemplateSetting } from '../nda/settings';
import { readSettings } from '../settings';
import { showsRestrictedAnswersSetting } from './portal-settings';
import type { Db } from '../db';

export interface AnswerAccess {
	tiers: GatedTier[];
	/** The agreement that would open the `nda` answers a grant already covers. */
	owed: string | null;
}

const CLOSED: AnswerAccess = { tiers: [], owed: null };

/** Whole tiers only: a grant for single documents or groups says nothing about answers. */
export async function answerAccess(db: Db, requesterId: string): Promise<AnswerAccess> {
	const [shown, defaultTemplateId, scope] = await readSettings(db, [
		showsRestrictedAnswersSetting,
		defaultTemplateSetting,
		acceptanceScopeSetting
	]);
	if (!shown) return CLOSED;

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
				isNull(accessGrant.revokedAt),
				gt(accessGrant.expiresAt, sql`now()`),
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

	const opened =
		waived !== undefined ||
		(await validAcceptance(db, {
			requesterId,
			companyDomain: first.companyDomain,
			templateId: defaultTemplateId,
			scope,
			locales: getConfig().locales
		})) !== null;
	if (opened) return { tiers: [...tiers, 'nda'], owed: null };

	const waiting = await db.$count(answer, restrictedAnswer(['nda']));
	return { tiers, owed: waiting > 0 ? defaultTemplateId : null };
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
	return { groups, tiers, count: groups.reduce((sum, group) => sum + group.answers.length, 0) };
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
