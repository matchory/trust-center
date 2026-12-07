import type { PortalSectionKey, PostureLinkKind, PostureStatus } from '#lib/content-types.ts';
import { m } from '#lib/paraglide/messages.js';

export const postureStatusLabel = (status: PostureStatus): string =>
	({
		none: m.admin_posture_status_none(),
		current: m.admin_posture_status_current(),
		on_request: m.admin_posture_status_on_request()
	})[status];

export const postureSectionLabel = (section: PortalSectionKey): string =>
	({
		documents: m.nav_documents(),
		controls: m.nav_controls(),
		subprocessors: m.nav_subprocessors(),
		faq: m.nav_faq(),
		updates: m.nav_updates()
	})[section];

/** One cell's worth: what kind of link, and where it points. */
export function postureLinkSummary(
	item: {
		linkKind: PostureLinkKind;
		linkDocumentId: string | null;
		linkSection: PortalSectionKey | null;
		linkUrl: string | null;
	},
	documentTitles: Record<string, Record<string, string>>,
	locale: string
): string {
	switch (item.linkKind) {
		case 'document': {
			if (!item.linkDocumentId) return m.admin_posture_link_document();
			const titles = documentTitles[item.linkDocumentId] ?? {};
			return `${m.admin_posture_link_document()}: ${titles[locale] ?? Object.values(titles)[0] ?? '—'}`;
		}
		case 'section':
			return item.linkSection
				? `${m.admin_posture_link_section()}: ${postureSectionLabel(item.linkSection)}`
				: m.admin_posture_link_section();
		case 'url':
			return item.linkUrl ?? m.admin_posture_link_url();
		default:
			return m.admin_posture_link_none();
	}
}
