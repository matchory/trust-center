import { and, asc, desc, eq, inArray, isNotNull, lte } from 'drizzle-orm';
import type { AnnouncedChange, UpdateKind } from '../../content-types';
import { pickTranslation } from '../../i18n/locale';
import type { Db } from '../db';
import { updatePost, updatePostSubprocessor, updatePostTranslation } from '../db/schema';
import { hasTranslation } from './translated';

export interface PublicUpdate {
	id: string;
	slug: string;
	kind: UpdateKind;
	publishedAt: Date;
	title: string;
	body: string;
	translationLocale: string;
	isTranslationFallback: boolean;
}

/**
 * One column answers both "is it published" and "is it scheduled": a null date
 * is a draft, a future date is scheduled, and neither is public yet. Exported
 * because notice coverage decides the same thing about the same posts, and a
 * post that has told nobody anything must mean that in both places.
 */
export function livePost() {
	return and(isNotNull(updatePost.publishedAt), lte(updatePost.publishedAt, new Date()));
}

/**
 * `limit` is for the home page, which shows the newest few: without it every
 * post's whole body crossed the wire to be cut to a sentence. The limit is
 * applied in SQL, so the translation a post needs to be listed at all is asked
 * for there too; counted afterwards, a post nobody translated would take one
 * of the places and the page would show fewer than it has.
 */
export async function listPublicUpdates(
	db: Db,
	opts: { locale: string; defaultLocale: string; limit?: number }
): Promise<PublicUpdate[]> {
	const query = db
		.select()
		.from(updatePost)
		.where(
			and(
				livePost(),
				hasTranslation(
					updatePostTranslation,
					updatePostTranslation.postId,
					updatePostTranslation.locale,
					updatePost.id,
					opts
				)
			)
		)
		.orderBy(desc(updatePost.publishedAt), asc(updatePost.slug));
	const rows = await (opts.limit === undefined ? query : query.limit(opts.limit));

	if (rows.length === 0) return [];

	const translations = await db
		.select()
		.from(updatePostTranslation)
		.where(
			inArray(
				updatePostTranslation.postId,
				rows.map((row) => row.id)
			)
		);

	const result: PublicUpdate[] = [];

	for (const row of rows) {
		if (!row.publishedAt) continue;
		const mine = translations.filter((item) => item.postId === row.id);

		const title = pickTranslation(
			mine.map((item) => ({ locale: item.locale, value: item.title })),
			opts.locale,
			opts.defaultLocale
		);
		if (!title) continue;

		const body = pickTranslation(
			mine.map((item) => ({ locale: item.locale, value: item.body })),
			opts.locale,
			opts.defaultLocale
		);
		if (!body) continue;

		result.push({
			id: row.id,
			slug: row.slug,
			kind: row.kind as UpdateKind,
			publishedAt: row.publishedAt,
			title: title.value,
			body: body.value,
			translationLocale: title.locale,
			isTranslationFallback: title.isFallback
		});
	}

	return result;
}

export interface AdminUpdate {
	id: string;
	slug: string;
	kind: UpdateKind;
	publishedAt: Date | null;
	translations: { locale: string; title: string; body: string }[];
	titles: Record<string, string>;
	/** The subprocessors the post names, each with what it announces about them. */
	subprocessors: AnnouncedSubprocessor[];
	updatedAt: Date;
}

export interface AnnouncedSubprocessor {
	id: string;
	direction: AnnouncedChange;
}

export async function listUpdatesForAdmin(db: Db): Promise<AdminUpdate[]> {
	const rows = await db
		.select()
		.from(updatePost)
		.orderBy(desc(updatePost.publishedAt), asc(updatePost.slug));
	if (rows.length === 0) return [];

	const translations = await db
		.select()
		.from(updatePostTranslation)
		.where(
			inArray(
				updatePostTranslation.postId,
				rows.map((row) => row.id)
			)
		);

	const links = await db
		.select()
		.from(updatePostSubprocessor)
		.where(
			inArray(
				updatePostSubprocessor.postId,
				rows.map((row) => row.id)
			)
		);

	return rows.map((row) => {
		const mine = translations.filter((item) => item.postId === row.id);
		return {
			id: row.id,
			slug: row.slug,
			kind: row.kind as UpdateKind,
			publishedAt: row.publishedAt,
			translations: mine.map((item) => ({
				locale: item.locale,
				title: item.title,
				body: item.body
			})),
			titles: Object.fromEntries(mine.map((item) => [item.locale, item.title])),
			subprocessors: links
				.filter((item) => item.postId === row.id)
				.map((item) => ({
					id: item.subprocessorId,
					direction: item.direction as AnnouncedChange
				})),
			updatedAt: row.updatedAt
		};
	});
}

export async function getUpdateForAdmin(db: Db, id: string): Promise<AdminUpdate | null> {
	return (await listUpdatesForAdmin(db)).find((row) => row.id === id) ?? null;
}

export async function createUpdate(
	db: Db,
	input: { slug: string; kind: UpdateKind; publishedAt?: Date | null }
): Promise<string> {
	const [row] = await db
		.insert(updatePost)
		.values({ slug: input.slug, kind: input.kind, publishedAt: input.publishedAt ?? null })
		.returning({ id: updatePost.id });

	if (!row) throw new Error('failed to insert update');
	return row.id;
}

export async function updateUpdate(
	db: Db,
	id: string,
	input: Partial<{ slug: string; kind: UpdateKind; publishedAt: Date | null }>
): Promise<boolean> {
	const changed = await db
		.update(updatePost)
		.set({ ...input, updatedAt: new Date() })
		.where(eq(updatePost.id, id))
		.returning({ id: updatePost.id });
	return changed.length > 0;
}

export async function deleteUpdate(db: Db, id: string): Promise<boolean> {
	const gone = await db
		.delete(updatePost)
		.where(eq(updatePost.id, id))
		.returning({ id: updatePost.id });
	return gone.length > 0;
}

export async function setUpdateTranslation(
	db: Db,
	postId: string,
	locale: string,
	values: { title: string; body: string }
): Promise<void> {
	await db
		.insert(updatePostTranslation)
		.values({ postId, locale, ...values })
		.onConflictDoUpdate({
			target: [updatePostTranslation.postId, updatePostTranslation.locale],
			set: values
		});
}

/** Replaces the link set wholesale — the form submits the complete list, the
 * same contract `setControlEvidence` has. */
export async function setUpdateSubprocessors(
	db: Db,
	postId: string,
	subprocessors: readonly AnnouncedSubprocessor[]
): Promise<void> {
	// Deduped here rather than in the editor's form schema, for the same reason
	// `replaceTopics` dedupes: the join table has a composite primary key, so a
	// repeated id raises a violation the caller cannot see coming. A post says
	// one thing about a subprocessor, so the operation refuses one named twice
	// with two directions before it gets here.
	const unique = [...new Map(subprocessors.map((item) => [item.id, item])).values()];
	await db.transaction(async (tx) => {
		await tx.delete(updatePostSubprocessor).where(eq(updatePostSubprocessor.postId, postId));
		if (unique.length > 0) {
			await tx.insert(updatePostSubprocessor).values(
				unique.map((item) => ({
					postId,
					subprocessorId: item.id,
					direction: item.direction
				}))
			);
		}
	});
}
