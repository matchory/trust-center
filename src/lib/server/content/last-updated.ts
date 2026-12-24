import { and, eq, max, sql } from 'drizzle-orm';
import type { Db } from '../db';
import {
	answer,
	certification,
	certificationTranslation,
	control,
	document,
	documentFile,
	postureStatement,
	postureStatementTranslation,
	subprocessor,
	updatePost
} from '../db/schema';
import { publicAnswer } from './answers';
import { publishedCertification } from './certifications';
import { shownControl } from './controls';
import { portalDocument } from './documents';
import { publishedPosture } from './posture';
import { shownSubprocessor } from './subprocessors';
import { hasTranslation } from './translated';
import { livePost } from './updates';

/**
 * Each type counts by its public list's own predicate, so a draft edit cannot move the date. Pins
 * and order count by `home_changed_at`, since they move no version.
 */
export async function portalLastUpdated(
	db: Db,
	opts: { locales: readonly string[] }
): Promise<Date | null> {
	const readableCertification = hasTranslation(
		certificationTranslation.certificationId,
		certification.id,
		opts.locales
	);
	const readablePosture = hasTranslation(
		postureStatementTranslation.statementId,
		postureStatement.id,
		opts.locales
	);

	const sources = [
		db
			.select({ at: max(document.contentChangedAt) })
			.from(document)
			.where(portalDocument()),
		db
			.select({ at: max(document.homeChangedAt) })
			.from(document)
			.where(portalDocument()),
		db
			.select({ at: max(documentFile.createdAt) })
			.from(documentFile)
			.innerJoin(document, eq(documentFile.documentId, document.id))
			.where(and(portalDocument(), eq(documentFile.isCurrent, true))),
		db
			.select({ at: max(certification.contentChangedAt) })
			.from(certification)
			.where(and(publishedCertification(), readableCertification)),
		db
			.select({ at: max(control.contentChangedAt) })
			.from(control)
			.where(shownControl()),
		db
			.select({ at: max(subprocessor.contentChangedAt) })
			.from(subprocessor)
			.where(shownSubprocessor(opts.locales)),
		db
			.select({ at: max(answer.contentChangedAt) })
			.from(answer)
			.where(publicAnswer()),
		db
			.select({ at: max(postureStatement.updatedAt) })
			.from(postureStatement)
			.where(and(publishedPosture(), readablePosture)),
		db
			.select({ at: max(postureStatement.homeChangedAt) })
			.from(postureStatement)
			.where(and(publishedPosture(), readablePosture)),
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
