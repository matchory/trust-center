import type { PagePath } from '#lib/page-path.ts';
import { m } from '#lib/paraglide/messages.js';
import type { PortalSectionKey } from '#lib/server/content/presence.ts';

export type { PortalSectionKey };

export interface PortalSection {
	key: PortalSectionKey;
	path: PagePath;
	label: () => string;
}

export const PORTAL_SECTIONS: PortalSection[] = [
	{ key: 'documents', path: '/documents', label: () => m.nav_documents() },
	{ key: 'controls', path: '/controls', label: () => m.portal_nav_controls() },
	{ key: 'subprocessors', path: '/subprocessors', label: () => m.nav_subprocessors() },
	{ key: 'faq', path: '/faq', label: () => m.portal_nav_faq() },
	{ key: 'updates', path: '/updates', label: () => m.portal_nav_updates() }
];

export function presentPortalSections(keys: readonly PortalSectionKey[]): PortalSection[] {
	return PORTAL_SECTIONS.filter((section) => keys.includes(section.key));
}
