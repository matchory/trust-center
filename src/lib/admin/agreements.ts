import { languageName } from '#lib/i18n/locale.ts';
import { m } from '#lib/paraglide/messages.js';
import { nameOf } from './names';

export function blockedAgreementSentence(
	blocked: { slug: string; names: Record<string, string>; locales: readonly string[] },
	locale: string,
	defaultLocale: string
): string {
	const languages = blocked.locales.map((entry) => languageName(entry, locale)).join(', ');
	return m.admin_grant_blocked({
		name: nameOf(blocked.names, locale, defaultLocale) ?? blocked.slug,
		locales: languages ? ` (${m.admin_agreement_blocked_locales({ locales: languages })})` : ''
	});
}

export function agreementState(
	effectiveVersion: number | null,
	everPublished: boolean
): 'draft' | 'published' | 'hidden' {
	if (effectiveVersion !== null) return 'published';
	return everPublished ? 'hidden' : 'draft';
}

type Version = { version: number; effectiveFrom: Date | null; retiredAt: Date | null };

export type VersionStanding = 'draft' | 'in-force' | 'superseded' | 'retired';

export function versionStanding(
	version: Version,
	effectiveVersion: number | null
): VersionStanding {
	if (version.retiredAt) return 'retired';
	if (!version.effectiveFrom) return 'draft';
	return version.version === effectiveVersion ? 'in-force' : 'superseded';
}

export const STANDING_LABEL: Record<VersionStanding, () => string> = {
	draft: m.admin_agreement_draft,
	'in-force': m.admin_agreement_in_force,
	superseded: m.admin_agreement_not_in_force,
	retired: m.admin_agreement_retired
};

const ELEMENT: Record<string, () => string> = {
	blockquote: () => m.admin_markdown_element_quote(),
	code: () => m.admin_markdown_element_code(),
	inlineCode: () => m.admin_markdown_element_code(),
	link: () => m.admin_markdown_element_link(),
	linkReference: () => m.admin_markdown_element_link(),
	definition: () => m.admin_markdown_element_link(),
	image: () => m.admin_markdown_element_image(),
	imageReference: () => m.admin_markdown_element_image(),
	html: () => m.admin_markdown_element_html(),
	table: () => m.admin_markdown_element_table(),
	footnoteDefinition: () => m.admin_markdown_element_footnote(),
	footnoteReference: () => m.admin_markdown_element_footnote()
};

const list = (words: readonly string[], locale: string) =>
	new Intl.ListFormat(locale, { type: 'conjunction' }).format([...new Set(words)]);

export function markdownElements(types: readonly string[], locale: string): string | null {
	const words = types.flatMap((type) => ELEMENT[type]?.() ?? []);
	return words.length > 0 ? list(words, locale) : null;
}

/** An import keeps the words of a `delete` node: only the strike is gone. */
export function importNotices(dropped: readonly string[], locale: string): string[] {
	// `tableRow` and `tableCell` only ever come with a `table`.
	const lost = dropped.filter((type) => !['delete', 'tableRow', 'tableCell'].includes(type));
	const known = lost.filter((type) => ELEMENT[type]).map((type) => ELEMENT[type]!());
	const words =
		known.length < lost.length ? [...known, m.admin_agreement_import_dropped_unknown()] : known;
	return [
		...(dropped.includes('delete') ? [m.admin_agreement_import_struck()] : []),
		...(words.length > 0
			? [m.admin_agreement_import_dropped({ elements: list(words, locale) })]
			: [])
	];
}

export const nextVersionNumber = (versions: readonly Version[]): number =>
	Math.max(0, ...versions.map((version) => version.version)) + 1;

/**
 * The version in force, or else the one published last: after a language is added to `LOCALES` none
 * is complete, and only a new version can take the missing text.
 */
export function versionToCopy<V extends Version>(
	versions: readonly V[],
	effectiveVersion: number | null
): V | null {
	const inForce = versions.find((version) => version.version === effectiveVersion);
	if (inForce) return inForce;
	const published = versions.filter((version) => version.effectiveFrom && !version.retiredAt);
	return published.reduce<V | null>(
		(latest, version) =>
			!latest || version.effectiveFrom! > latest.effectiveFrom! ? version : latest,
		null
	);
}
