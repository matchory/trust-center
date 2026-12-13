import { and, eq, max, sql } from 'drizzle-orm';
import type { Db } from '../db';
import {
	answer,
	certification,
	control,
	document,
	documentFile,
	postureStatement,
	subprocessor,
	updatePost
} from '../db/schema';
import { publicAnswer } from './answers';
import { publishedCertification } from './certifications';
import { shownControl } from './controls';
import { portalDocument } from './documents';
import { publishedPosture } from './posture';
import { publishedSubprocessor } from './subprocessors';
import { livePost } from './updates';

/**
 * When anything a visitor can see on the portal last changed: the home panel's
 * "Last updated" line (spec §6.2), which replaces the figure's "Last reviewed",
 * because nothing records a review and the page must not claim one.
 *
 * Each content type counts by the same predicate its public list filters on,
 * so a draft edit cannot move the date. An update counts from the day it went
 * out rather than its last edit, and a new file version of a published
 * document counts although the upload leaves the document row untouched: it is
 * the change a reviewer most wants dated, and the documents list dates it too.
 * An answer counts from its `content_changed_at`, not its `updated_at`, which a
 * review, an approval or a reference also moves, none of which a visitor sees.
 *
 * One statement, because the home page asks on every uncached request.
 * `greatest` skips nulls, so a type with nothing published simply drops out,
 * and the answer is null only when nothing is published at all.
 */
export async function portalLastUpdated(db: Db): Promise<Date | null> {
	const sources = [
		db
			.select({ at: max(document.updatedAt) })
			.from(document)
			.where(portalDocument()),
		db
			.select({ at: max(documentFile.createdAt) })
			.from(documentFile)
			.innerJoin(document, eq(documentFile.documentId, document.id))
			.where(and(portalDocument(), eq(documentFile.isCurrent, true))),
		db
			.select({ at: max(certification.updatedAt) })
			.from(certification)
			.where(publishedCertification()),
		db
			.select({ at: max(control.updatedAt) })
			.from(control)
			.where(shownControl()),
		db
			.select({ at: max(subprocessor.updatedAt) })
			.from(subprocessor)
			.where(publishedSubprocessor()),
		db
			.select({ at: max(answer.contentChangedAt) })
			.from(answer)
			.where(publicAnswer()),
		db
			.select({ at: max(postureStatement.updatedAt) })
			.from(postureStatement)
			.where(publishedPosture()),
		db
			.select({ at: max(updatePost.publishedAt) })
			.from(updatePost)
			.where(livePost())
	].map((query) => sql`(${query.getSQL()})`);

	const [row] = await db
		.select({
			at: sql`greatest(${sql.join(sources, sql`, `)})`.mapWith(document.updatedAt)
		})
		.from(sql`(select 1) as last_updated`);

	return row?.at ?? null;
}
