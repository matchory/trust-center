import type { DocumentTier } from '#lib/content-types.ts';

/** One heading of the request form's document list, with what can be asked for under it. */
export interface RequestGroup {
	id: string;
	/** Null for documents the documents page places under no category. */
	name: string | null;
	/** The name's language when it is not the page's. */
	lang: string | null;
	documents: {
		id: string;
		slug: string;
		title: string;
		summary: string | null;
		tier: DocumentTier;
	}[];
}
