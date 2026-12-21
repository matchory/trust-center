import type { AnswerTier } from '#lib/content-types.ts';

/**
 * The enabled locales whose FAQ page lists a published public answer.
 *
 * The page skips an answer with no question in the reader's locale nor in the
 * default one (`listPublicAnswers`, through `pickTranslation`): written in the
 * default locale it is listed everywhere, otherwise only where its own locale
 * has it.
 */
export function answerShownIn(
	questionLocales: readonly string[],
	locales: readonly string[],
	defaultLocale: string
): string[] {
	return questionLocales.includes(defaultLocale)
		? [...locales]
		: locales.filter((locale) => questionLocales.includes(locale));
}

/**
 * The one status chip, true of what the portal's FAQ page does with the
 * answer (`publicAnswer()`): it lists published answers on the public tier
 * only, so a published answer on another tier is `restricted`, which is its
 * purpose rather than a fault; a published public one the page cannot list
 * (no question in a language it reads, or a category with no name to head
 * it) is `hidden`.
 */
export function answerContentState(input: {
	published: boolean;
	tier: AnswerTier;
	shownIn: readonly string[];
	categoryNamed: boolean;
}): 'draft' | 'published' | 'restricted' | 'hidden' {
	if (!input.published) return 'draft';
	if (input.tier !== 'public') return 'restricted';
	return input.shownIn.length > 0 && input.categoryNamed ? 'published' : 'hidden';
}
