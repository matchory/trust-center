import { nameOf } from '#lib/admin/names.ts';
import { UPDATE_SEGMENTS, updateShownIn, updateState } from '#lib/admin/updates.ts';
import { UPDATE_KINDS } from '#lib/content-types.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { listSubprocessorOptions } from '#lib/server/content/subprocessors.ts';
import { listUpdatesForAdmin } from '#lib/server/content/updates.ts';
import { getDb } from '#lib/server/db/instance.ts';
import type { PageServerLoad } from './$types';

// Newest first, as the portal lists them, with drafts (no date) on top: an
// update has no order of its own beyond its date, so there is nothing to drag.
export const load: PageServerLoad = async ({ locals, url }) => {
	const db = getDb();
	const [posts, subprocessors] = await Promise.all([
		listUpdatesForAdmin(db),
		listSubprocessorOptions(db)
	]);
	const { locales, defaultLocale } = getConfig();
	const now = new Date();
	const names = new Map(subprocessors.map((item) => [item.id, item.name]));

	const rows = posts.map((post) => {
		const shownIn = updateShownIn(
			post.translations.map((translation) => translation.locale),
			locales,
			defaultLocale
		);
		return {
			id: post.id,
			slug: post.slug,
			kind: post.kind,
			title: nameOf(post.titles, locals.locale, defaultLocale) ?? post.slug,
			titles: post.titles,
			publishedAt: post.publishedAt,
			state: updateState(post.publishedAt, now, shownIn),
			announces: post.subprocessors.flatMap((item) => {
				const name = names.get(item.id);
				return name ? [{ name, direction: item.direction }] : [];
			})
		};
	});

	const segment =
		UPDATE_SEGMENTS.find((value) => value === url.searchParams.get('segment')) ?? 'all';
	const kind = UPDATE_KINDS.find((value) => value === url.searchParams.get('kind')) ?? null;
	const inSegment = (row: (typeof rows)[number], value: (typeof UPDATE_SEGMENTS)[number]) =>
		value === 'all' ||
		(value === 'published'
			? row.state === 'published' || row.state === 'hidden'
			: row.state === value);
	const ofKind = rows.filter((row) => kind === null || row.kind === kind);

	return {
		segment,
		kind,
		total: rows.length,
		counts: Object.fromEntries(
			UPDATE_SEGMENTS.map((value) => [value, ofKind.filter((row) => inSegment(row, value)).length])
		) as Record<(typeof UPDATE_SEGMENTS)[number], number>,
		posts: ofKind.filter((row) => inSegment(row, segment))
	};
};
