import { and, count, eq, exists, sql } from 'drizzle-orm';
import { GATED_TIERS, type GatedTier } from '../../content-types';
import { getConfig } from '../config';
import { restrictedAnswer } from '../content/answers';
import { hasTranslation } from '../content/translated';
import { answer, answerCategoryTranslation, answerTranslation } from '../db/schema';
import { defaultTemplateSetting } from '../nda/settings';
import { readSettings } from '../settings';
import { showsRestrictedAnswersSetting } from './portal-settings';
import type { Db } from '../db';

export interface TierAnswers {
	count: number;
	/** The agreement they need, or null for none. */
	templateId: string | null;
}

/**
 * What a grant for a whole tier opens besides documents. With no default agreement there is nothing
 * to accept, so `nda` answers open for nobody and the tier is absent.
 */
export async function restrictedAnswers(db: Db): Promise<Map<GatedTier, TierAnswers>> {
	const [enabled, defaultTemplateId] = await readSettings(db, [
		showsRestrictedAnswersSetting,
		defaultTemplateSetting
	]);
	if (!enabled) return new Map();

	const rows = await db
		.select({ tier: answer.tier, count: count() })
		.from(answer)
		.where(
			and(
				restrictedAnswer(GATED_TIERS),
				hasTranslation(answerTranslation.answerId, answer.id, getConfig().locales),
				// In any language: the page falls back to whichever name there is.
				exists(
					db
						.select({ one: sql`1` })
						.from(answerCategoryTranslation)
						.where(eq(answerCategoryTranslation.categoryId, answer.categoryId))
				)
			)
		)
		.groupBy(answer.tier);

	return new Map(
		rows
			.filter((row) => row.tier !== 'nda' || defaultTemplateId !== null)
			.map((row) => [
				row.tier as GatedTier,
				{ count: row.count, templateId: row.tier === 'nda' ? defaultTemplateId : null }
			])
	);
}
