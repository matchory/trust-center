import { localizePath } from '#lib/i18n/locale.ts';
import { m } from '#lib/paraglide/messages.js';
import { documentAction } from './document-action.ts';
import { PORTAL_SECTIONS } from './sections.ts';
import type { PublicPostureStatement } from './stand.ts';

export type PostureLink = { href: string; text: string; external?: boolean; download?: boolean };

export function postureLink(
	link: PublicPostureStatement['link'],
	locale: string
): PostureLink | null {
	if (!link) return null;
	if (link.kind === 'document') {
		const action = documentAction({ id: link.documentId, ...link }, locale);
		if (!action) return null;
		return action.kind === 'download'
			? { href: action.href, text: m.documents_download(), download: true }
			: { href: action.href, text: m.documents_request_access() };
	}
	if (link.kind === 'section') {
		const section = PORTAL_SECTIONS.find((item) => item.key === link.section);
		return section ? { href: localizePath(section.path, locale), text: section.label() } : null;
	}
	return { href: link.url, text: m.portal_home_stand_learn_more(), external: true };
}
