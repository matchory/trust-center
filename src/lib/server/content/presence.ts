import { and, exists, sql } from 'drizzle-orm';
import type { PortalSectionKey } from '../../content-types';
import type { Db } from '../db';
import {
	answer,
	answerTranslation,
	control,
	controlGroupTranslation,
	controlTranslation,
	document,
	documentCategoryTranslation,
	documentTranslation,
	subprocessor,
	subprocessorTranslation,
	updatePost,
	updatePostTranslation
} from '../db/schema';
import { publicAnswer } from './answers';
import { shownControl } from './controls';
import { portalDocument } from './documents';
import { publishedSubprocessor } from './subprocessors';
import { hasTranslation } from './translated';
import { livePost } from './updates';

// Declared in content-types so the posture schema's check constraint can name the
// same five keys without importing this module.
export type { PortalSectionKey };

/**
 * Which portal sections have anything a visitor in this locale would see
 * (spec §6.1: an empty section is left out of the navigation, the home page
 * and the sitemap, and answers 404).
 *
 * One statement of five `EXISTS`, because the portal layout asks this on every
 * request. Each predicate is the one that section's page filters on (imported
 * from the list's own module): documents of every listed tier, since the
 * documents page names gated ones too, and only controls the page draws a row
 * for, so a portal whose published controls are all "not applicable" has no
 * controls section.
 *
 * Each also asks for what the list needs to draw the row at all: a translation
 * in the visitor's locale or the default one, of the row and of the category or
 * group it sits under. Without that a published but untranslated record put its
 * section in the navigation and the sitemap with an empty page behind it. The
 * answer therefore depends on the locale, but only for content that exists in a
 * non-default locale alone: anything translated into the default locale is
 * present everywhere.
 */
export async function presentSections(
	db: Db,
	locales: { locale: string; defaultLocale: string }
): Promise<Set<PortalSectionKey>> {
	const any = (query: Parameters<typeof exists>[0]) => sql<boolean>`${exists(query)}`;
	const one = { one: sql`1` };

	const [row] = await db
		.select({
			documents: any(
				db
					.select(one)
					.from(document)
					.where(
						and(
							portalDocument(),
							hasTranslation(
								documentTranslation,
								documentTranslation.documentId,
								documentTranslation.locale,
								document.id,
								locales
							),
							hasTranslation(
								documentCategoryTranslation,
								documentCategoryTranslation.categoryId,
								documentCategoryTranslation.locale,
								document.categoryId,
								locales
							)
						)
					)
			),
			controls: any(
				db
					.select(one)
					.from(control)
					.where(
						and(
							shownControl(),
							hasTranslation(
								controlTranslation,
								controlTranslation.controlId,
								controlTranslation.locale,
								control.id,
								locales
							),
							hasTranslation(
								controlGroupTranslation,
								controlGroupTranslation.groupId,
								controlGroupTranslation.locale,
								control.groupId,
								locales
							)
						)
					)
			),
			subprocessors: any(
				db
					.select(one)
					.from(subprocessor)
					.where(
						and(
							publishedSubprocessor(),
							hasTranslation(
								subprocessorTranslation,
								subprocessorTranslation.subprocessorId,
								subprocessorTranslation.locale,
								subprocessor.id,
								locales
							)
						)
					)
			),
			faq: any(
				db
					.select(one)
					.from(answer)
					.where(
						and(
							publicAnswer(),
							hasTranslation(
								answerTranslation,
								answerTranslation.answerId,
								answerTranslation.locale,
								answer.id,
								locales
							)
						)
					)
			),
			updates: any(
				db
					.select(one)
					.from(updatePost)
					.where(
						and(
							livePost(),
							hasTranslation(
								updatePostTranslation,
								updatePostTranslation.postId,
								updatePostTranslation.locale,
								updatePost.id,
								locales
							)
						)
					)
			)
		})
		.from(sql`(select 1) as presence`);

	return new Set(
		(Object.entries(row ?? {}) as [PortalSectionKey, boolean][])
			.filter(([, present]) => present)
			.map(([key]) => key)
	);
}
