import { exists, sql } from 'drizzle-orm';
import type { PortalSectionKey } from '../../content-types';
import type { Db } from '../db';
import { answer, control, document, subprocessor, updatePost } from '../db/schema';
import { publicAnswer } from './answers';
import { shownControl } from './controls';
import { portalDocument } from './documents';
import { publishedSubprocessor } from './subprocessors';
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
 * Each predicate is the one that section's page filters on (imported from the
 * list's own module): documents of every listed tier, since the documents page
 * names gated ones too, and only controls the page draws a row for, so a portal
 * whose published controls are all "not applicable" has no controls section.
 */
export async function presentSections(db: Db): Promise<Set<PortalSectionKey>> {
	const any = (query: Parameters<typeof exists>[0]) => sql<boolean>`${exists(query)}`;
	const one = { one: sql`1` };

	const [row] = await db
		.select({
			documents: any(db.select(one).from(document).where(portalDocument())),
			controls: any(db.select(one).from(control).where(shownControl())),
			subprocessors: any(db.select(one).from(subprocessor).where(publishedSubprocessor())),
			faq: any(db.select(one).from(answer).where(publicAnswer())),
			updates: any(db.select(one).from(updatePost).where(livePost()))
		})
		.from(sql`(select 1) as presence`);

	return new Set(
		(Object.entries(row ?? {}) as [PortalSectionKey, boolean][])
			.filter(([, present]) => present)
			.map(([key]) => key)
	);
}
