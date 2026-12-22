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

export type { PortalSectionKey };

/** Uses each page's own predicate and translation rule, or a section could be linked with an empty page. */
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
