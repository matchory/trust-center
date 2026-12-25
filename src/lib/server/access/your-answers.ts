import { recordEvent } from '../audit';
import { getConfig } from '../config';
import { listRestrictedAnswers, type PublicAnswerGroup } from '../content/answers';
import { unlessPurged } from '../identity/requester';
import type { GatedTier } from '../../content-types';
import type { Db } from '../db';
import type { ResolvedAccess } from './resolve';

export async function grantedAnswers(
	db: Db,
	access: ResolvedAccess,
	options: { locale: string }
): Promise<{ groups: PublicAnswerGroup[]; tiers: GatedTier[]; count: number }> {
	const tiers = [...access.answers.keys()];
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
