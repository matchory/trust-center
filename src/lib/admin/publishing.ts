import { languageList, languageName } from '#lib/i18n/locale.ts';
import { PORTAL_CACHE_SECONDS } from '#lib/portal/cache.ts';

export function publishedState(
	published: boolean,
	readable: readonly string[]
): 'draft' | 'published' | 'hidden' {
	if (!published) return 'draft';
	return readable.length > 0 ? 'published' : 'hidden';
}

type Sentence = (inputs: { language: string; languages: string; seconds: number }) => string;

/** One sentence for an item readable in no language, in some, and in all. */
export function readableSentence(
	readable: readonly string[],
	site: { locale: string; locales: readonly string[]; defaultLocale: string },
	sentences: { none: Sentence; some: Sentence; all: Sentence }
): string {
	const { none, some, all } = sentences;
	const sentence =
		readable.length === 0 ? none : readable.length < site.locales.length ? some : all;
	return sentence({
		language: languageName(site.defaultLocale, site.locale),
		languages: languageList(readable, site.locale),
		seconds: PORTAL_CACHE_SECONDS
	});
}
