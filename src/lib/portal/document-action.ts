import type { DocumentTier } from '#lib/content-types.ts';
import { localizePath } from '#lib/i18n/locale.ts';

export type DocumentAction = { kind: 'download' | 'request'; href: string };

/** A public document without a file offers nothing: it cannot be requested either. */
export function documentAction(
	doc: { id: string; tier: DocumentTier; fileId: string | null },
	locale: string
): DocumentAction | null {
	if (doc.tier !== 'public') {
		return { kind: 'request', href: `${localizePath('/request', locale)}?document=${doc.id}` };
	}
	return doc.fileId ? { kind: 'download', href: `/api/documents/${doc.fileId}` } : null;
}
