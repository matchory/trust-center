import { and, eq, max, sql, type SQL } from 'drizzle-orm';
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
 *
 * One statement, because the home page asks on every uncached request.
 * `greatest` skips nulls, so a type with nothing published simply drops out,
 * and the answer is null only when nothing is published at all.
 */
export async function portalLastUpdated(db: Db): Promise<Date | null> {
	const newest = (query: SQL) => sql`(${query})`;

	const sources = [
		db
			.select({ at: max(document.updatedAt) })
			.from(document)
			.where(eq(document.status, 'published')),
		db
			.select({ at: max(documentFile.createdAt) })
			.from(documentFile)
			.innerJoin(document, eq(documentFile.documentId, document.id))
			.where(and(eq(document.status, 'published'), eq(documentFile.isCurrent, true))),
		db
			.select({ at: max(certification.updatedAt) })
			.from(certification)
			.where(eq(certification.published, true)),
		db
			.select({ at: max(control.updatedAt) })
			.from(control)
			.where(eq(control.published, true)),
		db
			.select({ at: max(subprocessor.updatedAt) })
			.from(subprocessor)
			.where(eq(subprocessor.published, true)),
		db
			.select({ at: max(answer.updatedAt) })
			.from(answer)
			.where(eq(answer.visibility, 'public')),
		db
			.select({ at: max(postureStatement.updatedAt) })
			.from(postureStatement)
			.where(eq(postureStatement.published, true)),
		db
			.select({ at: max(updatePost.publishedAt) })
			.from(updatePost)
			.where(livePost())
	].map((query) => newest(query.getSQL()));

	const [row] = await db
		.select({
			at: sql`greatest(${sql.join(sources, sql`, `)})`.mapWith(document.updatedAt)
		})
		.from(sql`(select 1) as last_updated`);

	return row?.at ?? null;
}
