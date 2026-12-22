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

/** Each type counts by its public list's own predicate, so a draft edit cannot move the date. */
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
