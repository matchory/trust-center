import { eq, exists, sql } from 'drizzle-orm';
import type { PortalSectionKey } from '../../content-types';
import type { Db } from '../db';
import { answer, control, document, subprocessor, updatePost } from '../db/schema';
import { livePost } from './updates';

// Declared in content-types so the posture schema's check constraint can name the
// same five keys without importing this module.
export type { PortalSectionKey };

/**
 * Which portal sections have anything published (spec §6.1: an empty section is
 * left out of the navigation, the home page and the sitemap, and answers 404).
 *
 * One statement of five `EXISTS`, because the portal layout asks this on every
 * request. Locale-independent on purpose: whether a section exists must not
 * change with the language, or `/de/faq` could 404 while `/en/faq` renders.
 * Each predicate is the one that section's public list filters on — documents
 * of every tier, since the documents page names gated ones too.
 */
export async function presentSections(db: Db): Promise<Set<PortalSectionKey>> {
	const any = (query: Parameters<typeof exists>[0]) => sql<boolean>`${exists(query)}`;
	const one = { one: sql`1` };

	const [row] = await db
		.select({
			documents: any(db.select(one).from(document).where(eq(document.status, 'published'))),
			controls: any(db.select(one).from(control).where(eq(control.published, true))),
			subprocessors: any(db.select(one).from(subprocessor).where(eq(subprocessor.published, true))),
			faq: any(db.select(one).from(answer).where(eq(answer.visibility, 'public'))),
			updates: any(db.select(one).from(updatePost).where(livePost()))
		})
		.from(sql`(select 1) as presence`);

	return new Set(
		(Object.entries(row ?? {}) as [PortalSectionKey, boolean][])
			.filter(([, present]) => present)
			.map(([key]) => key)
	);
}
