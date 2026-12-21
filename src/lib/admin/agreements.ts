import { m } from '#lib/paraglide/messages.js';

/**
 * The one status chip of an agreement. `published` only while a version is in
 * force, since that is what a requester is asked to sign; one that was
 * published but has none in force now (every version retired, or the newest
 * missing a language enabled since) is `hidden`, and one never published is a
 * `draft`.
 */
export function agreementState(
	effectiveVersion: number | null,
	everPublished: boolean
): 'draft' | 'published' | 'hidden' {
	if (effectiveVersion !== null) return 'published';
	return everPublished ? 'hidden' : 'draft';
}

/** Where one version stands, as its chip and the rail say it. */
export type VersionStanding = 'draft' | 'in-force' | 'superseded' | 'retired';

export function versionStanding(
	version: { version: number; effectiveFrom: Date | null; retiredAt: Date | null },
	effectiveVersion: number | null
): VersionStanding {
	if (version.retiredAt) return 'retired';
	if (!version.effectiveFrom) return 'draft';
	return version.version === effectiveVersion ? 'in-force' : 'superseded';
}

/**
 * The words for a Markdown element an agreement cannot show (`parseAgreementBody`
 * refuses it, an import drops it), in place of the parser's node type: an
 * author reads "Bild", never `imageReference`.
 */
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

/** The elements named once each, in the reader's list style; null when none is known. */
export function markdownElements(types: readonly string[], locale: string): string | null {
	const words = [...new Set(types.filter((type) => ELEMENT[type]).map((type) => ELEMENT[type]!()))];
	return words.length > 0
		? new Intl.ListFormat(locale, { type: 'conjunction' }).format(words)
		: null;
}
