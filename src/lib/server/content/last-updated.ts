import { and, eq, exists, inArray, max, sql } from 'drizzle-orm';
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
 * A certification, a subprocessor or a posture statement counts only where some enabled
 * locale can read it: the home page skips one with no scope (or no text) in
 * the reader's locale nor the default, so one with none in any enabled locale
 * is shown nowhere, and editing it changes nothing a visitor sees. A posture
 * statement also counts from `home_changed_at`, the last change to which
 * statements the home page shows or their order, which moves no version; a
 * document listed on the portal from its own `home_changed_at`, the last pin,
 * unpin or reorder of the home page's documents that touched it.
 *
 * One statement, because the home page asks on every uncached request.
 * `greatest` skips nulls, so a type with nothing published simply drops out,
 * and the answer is null only when nothing is published at all.
 */
export async function portalLastUpdated(
	db: Db,
	opts: { locales: readonly string[] }
): Promise<Date | null> {
	const locales = [...opts.locales];
	const readableCertification = exists(
		db
			.select({ one: sql`1` })
			.from(certificationTranslation)
			.where(
				and(
					eq(certificationTranslation.certificationId, certification.id),
					inArray(certificationTranslation.locale, locales)
				)
			)
	);
	const readablePosture = exists(
		db
			.select({ one: sql`1` })
			.from(postureStatementTranslation)
			.where(
				and(
					eq(postureStatementTranslation.statementId, postureStatement.id),
					inArray(postureStatementTranslation.locale, locales)
				)
			)
	);

	const sources = [
		db
			.select({ at: max(document.updatedAt) })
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
			.select({ at: max(certification.updatedAt) })
			.from(certification)
			.where(and(publishedCertification(), readableCertification)),
		db
			.select({ at: max(control.updatedAt) })
			.from(control)
			.where(shownControl()),
		db
			.select({ at: max(subprocessor.updatedAt) })
			.from(subprocessor)
			.where(shownSubprocessor(locales)),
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
