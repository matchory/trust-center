import type { PortalSectionKey, PostureLinkKind, PostureStatus } from '#lib/content-types.ts';
import { PORTAL_SECTIONS } from '#lib/portal/sections.ts';
import { m } from '#lib/paraglide/messages.js';

export const postureStatusLabel = (status: PostureStatus): string =>
	({
		none: m.admin_posture_status_none(),
		current: m.admin_posture_status_current(),
		on_request: m.admin_posture_status_on_request()
	})[status];

/** The section's name as the portal's own navigation shows it, which is what a statement links a visitor to. */
export const postureSectionLabel = (section: PortalSectionKey): string =>
	PORTAL_SECTIONS.find((entry) => entry.key === section)!.label();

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
