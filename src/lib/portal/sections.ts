import { m } from '#lib/paraglide/messages.js';
import type { PortalSectionKey } from '#lib/server/content/presence.ts';

export type { PortalSectionKey };

export interface PortalSection {
	/** Which `presentSections` answer decides whether this entry is shown. */
	key: PortalSectionKey;
	/** Locale-free path, e.g. `/documents`. `localizePath` adds the prefix. */
	path: string;
	/** A Paraglide message accessor, called at render time so it resolves per request. */
	label: () => string;
}

/**
 * The portal's content sections, in display order. Each content type appends its
 * own entry here as it lands, so adding a section is one line rather than an
 * edit to the layout, the landing page, and the sitemap.
 *
 * Subscribe is not one: it has no content to be absent, and spec §6.1 moves it
 * out of the navigation to the home page, the updates page and the footer.
 */
export const PORTAL_SECTIONS: PortalSection[] = [
	{ key: 'documents', path: '/documents', label: () => m.nav_documents() },
	{ key: 'controls', path: '/controls', label: () => m.portal_nav_controls() },
	{ key: 'subprocessors', path: '/subprocessors', label: () => m.nav_subprocessors() },
	{ key: 'faq', path: '/faq', label: () => m.portal_nav_faq() },
	{ key: 'updates', path: '/updates', label: () => m.portal_nav_updates() }
];

/** The sections the portal layout found content for, in display order. */
export function presentPortalSections(keys: readonly PortalSectionKey[]): PortalSection[] {
	return PORTAL_SECTIONS.filter((section) => keys.includes(section.key));
}
