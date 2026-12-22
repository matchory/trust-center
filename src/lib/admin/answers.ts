import type { AnswerTier } from '#lib/content-types.ts';
import { publishedState } from './publishing.ts';

export function answerContentState(input: {
	published: boolean;
	tier: AnswerTier;
	shownIn: readonly string[];
	categoryNamed: boolean;
}): 'draft' | 'published' | 'restricted' | 'hidden' {
	if (input.published && input.tier !== 'public') return 'restricted';
	return publishedState(input.published, input.categoryNamed ? input.shownIn : []);
}

/** A phrasing by what it says: one just saved has no id the page knows yet. */
export const variantKey = (variant: { locale: string; question: string }) =>
	JSON.stringify([variant.locale, variant.question]);
