import type { DocumentTier } from '#lib/content-types.ts';
import { localizePath } from '#lib/i18n/locale.ts';

export type DocumentAction = { kind: 'download' | 'request'; href: string };

/**
 * What a row offers for a document, decided once for the home page, the
 * documents page and the "Where we stand" panel. A public document is a
 * download when it has a file in the reader's language or the default, and
 * nothing when it has none: it cannot be requested, so a "Request access" link
 * would open a form that does not list it. Every other tier is a request.
 */
export function documentAction(
	doc: { id: string; tier: DocumentTier; fileId: string | null },
	locale: string
): DocumentAction | null {
	if (doc.tier !== 'public') {
		return { kind: 'request', href: `${localizePath('/request', locale)}?document=${doc.id}` };
	}
	return doc.fileId ? { kind: 'download', href: `/api/documents/${doc.fileId}` } : null;
}
