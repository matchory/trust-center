import type { DocumentTier } from '#lib/content-types.ts';

export interface RequestGroup {
	id: string;
	name: string | null;
	lang: string | null;
	documents: {
		id: string;
		slug: string;
		title: string;
		summary: string | null;
		tier: DocumentTier;
	}[];
}
