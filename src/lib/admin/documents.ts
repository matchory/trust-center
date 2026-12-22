import type { DocumentStatus } from '#lib/content-types.ts';
import { readableIn } from '#lib/i18n/locale.ts';
import { publishedState } from './publishing.ts';

export function documentShownIn(
	titleLocales: readonly string[],
	categoryLocales: readonly string[],
	locales: readonly string[],
	defaultLocale: string
): string[] {
	return readableIn(
		titleLocales,
		readableIn(categoryLocales, locales, defaultLocale),
		defaultLocale
	);
}

export const documentState = (status: DocumentStatus, shownIn: readonly string[]) =>
	status === 'archived' ? status : publishedState(status === 'published', shownIn);
