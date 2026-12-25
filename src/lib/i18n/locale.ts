import type { Existing } from '../page-path.ts';

export interface StrippedPath {
	locale: string | null;
	path: string;
}

export function stripLocale(pathname: string, locales: readonly string[]): StrippedPath {
	const segments = pathname.split('/');
	const candidate = segments[1];

	if (candidate === undefined || !locales.includes(candidate)) {
		return { locale: null, path: pathname };
	}

	const rest = `/${segments.slice(2).join('/')}`;
	return { locale: candidate, path: rest === '/' ? '/' : rest.replace(/\/$/, '') };
}

function parseAcceptLanguage(header: string): string[] {
	return header
		.split(',')
		.map((part) => {
			const [tag = '', ...params] = part.trim().split(';');
			const q = params
				.map((p) => p.trim())
				.find((p) => p.startsWith('q='))
				?.slice(2);
			return { tag: tag.trim().toLowerCase(), q: q === undefined ? 1 : Number.parseFloat(q) };
		})
		.filter((entry) => entry.tag.length > 0 && !Number.isNaN(entry.q))
		.sort((a, b) => b.q - a.q)
		.map((entry) => entry.tag);
}

export function resolveLocale(
	input: { pathLocale: string | null; acceptLanguage?: string },
	locales: readonly string[],
	defaultLocale: string
): string {
	if (input.pathLocale !== null && locales.includes(input.pathLocale)) {
		return input.pathLocale;
	}

	if (input.acceptLanguage) {
		for (const tag of parseAcceptLanguage(input.acceptLanguage)) {
			const base = tag.split('-')[0];
			const match = locales.find((locale) => locale === tag || locale === base);
			if (match) return match;
		}
	}

	return defaultLocale;
}

export interface PickedTranslation<T> {
	value: T;
	locale: string;
	isFallback: boolean;
}

export function pickTranslation<T>(
	translations: readonly { locale: string; value: T }[],
	requested: string,
	defaultLocale: string
): PickedTranslation<T> | null {
	const exact = translations.find((t) => t.locale === requested);
	if (exact) return { value: exact.value, locale: exact.locale, isFallback: false };

	const fallback = translations.find((t) => t.locale === defaultLocale);
	if (fallback) return { value: fallback.value, locale: fallback.locale, isFallback: true };

	return null;
}

/** For what must be offered in whatever language there is; the caller's order decides among others. */
export function pickInAnyLanguage<T extends { locale: string }>(
	rows: readonly T[],
	requested: string,
	defaultLocale: string
): PickedTranslation<T> | null {
	const row =
		rows.find((candidate) => candidate.locale === requested) ??
		rows.find((candidate) => candidate.locale === defaultLocale) ??
		rows[0];
	return row ? { value: row, locale: row.locale, isFallback: row.locale !== requested } : null;
}

/** The locales in which `pickTranslation` finds a text. */
export function readableIn(
	textLocales: readonly string[],
	locales: readonly string[],
	defaultLocale: string
): string[] {
	return locales.filter(
		(locale) => textLocales.includes(locale) || textLocales.includes(defaultLocale)
	);
}

export function localizePath<const Link extends string>(
	path: Link & Existing<Link>,
	locale: string
): string {
	return localizeAnyPath(path, locale);
}

/** Unchecked: for the path of the current request, not for a link to a page. */
export function localizeAnyPath(path: string, locale: string): string {
	return path === '/' ? `/${locale}` : `/${locale}${path}`;
}

export function endonym(locale: string): string {
	return new Intl.DisplayNames([locale], { type: 'language' }).of(locale) ?? locale;
}

export function languageName(locale: string, readerLocale: string): string {
	return new Intl.DisplayNames([readerLocale], { type: 'language' }).of(locale) ?? locale;
}

export const languageList = (locales: readonly string[], readerLocale: string): string =>
	new Intl.ListFormat(readerLocale, { type: 'conjunction' }).format(
		locales.map((locale) => languageName(locale, readerLocale))
	);

export type LocaleRoute =
	| { kind: 'localized'; locale: string; path: string }
	| { kind: 'unprefixed'; path: string }
	| { kind: 'unknown-locale'; locale: string };

export function classifyPath(
	pathname: string,
	compiled: readonly string[],
	enabled: readonly string[]
): LocaleRoute {
	const { locale, path } = stripLocale(pathname, compiled);

	if (locale === null) return { kind: 'unprefixed', path };
	if (!enabled.includes(locale)) return { kind: 'unknown-locale', locale };
	return { kind: 'localized', locale, path };
}
