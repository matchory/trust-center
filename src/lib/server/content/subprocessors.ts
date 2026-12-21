import { and, asc, eq, exists, inArray, sql } from 'drizzle-orm';
import { pickTranslation } from '../../i18n/locale';
import { livePost } from './updates';
import type { Db } from '../db';
import {
	subprocessor,
	subprocessorTranslation,
	updatePost,
	updatePostSubprocessor
} from '../db/schema';

/** The part of a logo's digest its address carries. */
export const logoDigestVersion = (sha256: string) => sha256.slice(0, 12);

/**
 * A stored logo's address on this server, versioned by its digest: a replaced
 * logo is a new address, so the route may let a versioned request be kept for
 * good (as the branding logos are).
 */
export function subprocessorLogoUrl(id: string, sha256: string): string {
	return `/api/subprocessors/${id}/logo?v=${logoDigestVersion(sha256)}`;
}

/** What a page shows of a stored logo: never its storage key. */
export interface SubprocessorLogo {
	url: string;
	contentType: string;
	source: 'uploaded' | 'fetched';
}

function logoOf(row: {
	id: string;
	logoSha256: string | null;
	logoContentType: string | null;
	logoSource: string | null;
}): SubprocessorLogo | null {
	if (!row.logoSha256 || !row.logoContentType || !row.logoSource) return null;
	return {
		url: subprocessorLogoUrl(row.id, row.logoSha256),
		contentType: row.logoContentType,
		source: row.logoSource as SubprocessorLogo['source']
	};
}

export interface PublicSubprocessor {
	id: string;
	slug: string;
	name: string;
	/** The logo's versioned address, or null for the monogram. */
	logoUrl: string | null;
	legalEntity: string;
	country: string;
	region: string;
	hostingProvider: string | null;
	dpaUrl: string | null;
	startedAt: Date | null;
	endedAt: Date | null;
	purpose: string;
	dataCategories: string;
	purposeLocale: string;
	isPurposeFallback: boolean;
}

/**
 * The one subprocessor predicate (CLAUDE.md: pages, search, section presence
 * and the rest share one per content type): listed on the portal for a
 * reader of one of `locales`, ended entries included. That is published,
 * with a translation in one of them: the list picks a row's texts in the
 * reader's locale or the default one (`pickTranslation`) and skips a row with
 * neither, so a published row with no translation is listed nowhere and is
 * not "on the portal" for search, presence, the last-updated date or the
 * logo route either. Pass the reader's locale and the default for one
 * reader's view, every enabled locale for "anywhere".
 */
export function shownSubprocessor(locales: readonly string[]) {
	return and(
		eq(subprocessor.published, true),
		exists(
			sql`(SELECT 1 FROM ${subprocessorTranslation} WHERE ${subprocessorTranslation.subprocessorId} = ${subprocessor.id} AND ${inArray(subprocessorTranslation.locale, [...locales])})`
		)
	);
}

/** Split rather than filtered: an ended entry stays visible under its own heading. */
export async function listPublicSubprocessors(
	db: Db,
	opts: { locale: string; defaultLocale: string }
): Promise<{ current: PublicSubprocessor[]; former: PublicSubprocessor[] }> {
	const rows = await db
		.select()
		.from(subprocessor)
		.where(shownSubprocessor([opts.locale, opts.defaultLocale]))
		.orderBy(asc(subprocessor.position), asc(subprocessor.name));

	if (rows.length === 0) return { current: [], former: [] };

	const translations = await db
		.select()
		.from(subprocessorTranslation)
		.where(
			inArray(
				subprocessorTranslation.subprocessorId,
				rows.map((row) => row.id)
			)
		);

	const now = Date.now();
	const current: PublicSubprocessor[] = [];
	const former: PublicSubprocessor[] = [];

	for (const row of rows) {
		const mine = translations.filter((item) => item.subprocessorId === row.id);

		const purpose = pickTranslation(
			mine.map((item) => ({ locale: item.locale, value: item.purpose })),
			opts.locale,
			opts.defaultLocale
		);
		if (!purpose) continue;

		const dataCategories = pickTranslation(
			mine.map((item) => ({ locale: item.locale, value: item.dataCategories })),
			opts.locale,
			opts.defaultLocale
		);
		if (!dataCategories) continue;

		const entry: PublicSubprocessor = {
			id: row.id,
			slug: row.slug,
			name: row.name,
			logoUrl: logoOf(row)?.url ?? null,
			legalEntity: row.legalEntity,
			country: row.country,
			region: row.region,
			hostingProvider: row.hostingProvider,
			dpaUrl: row.dpaUrl,
			startedAt: row.startedAt,
			endedAt: row.endedAt,
			purpose: purpose.value,
			dataCategories: dataCategories.value,
			purposeLocale: purpose.locale,
			isPurposeFallback: purpose.isFallback
		};

		if (row.endedAt === null || row.endedAt.getTime() > now) current.push(entry);
		else former.push(entry);
	}

	return { current, former };
}

export interface NewSubprocessor {
	slug: string;
	name: string;
	legalEntity: string;
	country: string;
	region: string;
	domain?: string | null;
	hostingProvider: string | null;
	dpaUrl: string | null;
	startedAt: Date | null;
	endedAt: Date | null;
	position?: number;
}

export interface AdminSubprocessor extends Omit<NewSubprocessor, 'position'> {
	id: string;
	domain: string | null;
	logo: SubprocessorLogo | null;
	published: boolean;
	position: number;
	updatedAt: Date;
	translations: { locale: string; purpose: string; dataCategories: string }[];
	coverage: NoticeCoverage;
}

export type NoticeCoverage = 'addition-unannounced' | 'removal-unannounced' | null;

/**
 * Whether a subprocessor change has an announcement behind it (spec §7).
 * Computed from `published`, `started_at`, `ended_at` and the live covering
 * posts — no new state and no new timestamps.
 *
 * Deliberately not driven by `updated_at`: that column bumps on any edit, so a
 * typo fix in a hosting provider's name would raise a notice warning, and a
 * warning that fires on noise is one nobody reads (P4.10).
 *
 * `coveringPublishedAt` must already be filtered to LIVE posts — published_at
 * not null and not in the future. A draft or scheduled post is not coverage:
 * nobody has been told yet, and a warning that cleared the moment an
 * announcement was *written* would clear before the obligation is discharged.
 *
 * Both conditions are anchored to a window, not just a lower bound (P4.22).
 * The addition needs a covering post on/after `startedAt` AND — when there is
 * an `endedAt` — strictly before it. A post published on or after the removal
 * is evidence the removal was announced, not the addition: without that upper
 * bound, a subprocessor added silently and removed later *with* an
 * announcement would have its addition warning cleared retroactively by a
 * post announcing the opposite fact — the one case this exists for. (An
 * earlier version anchored only the lower bound and missed this; a lower
 * bound alone cannot reject a post that comes after the removal.)
 */
export function noticeCoverage(input: {
	published: boolean;
	startedAt: Date | null;
	endedAt: Date | null;
	coveringPublishedAt: readonly Date[];
}): NoticeCoverage {
	// An unpublished subprocessor was never disclosed, so nothing about it needs
	// announcing — including its removal. The operator sees `published: false`
	// in the same row and needs no second signal.
	if (!input.published) return null;

	// A covering post counts for a given event only if its publish date falls
	// in that event's window: on/after the event itself, and — for the
	// addition only — strictly before a later removal.
	const covers = (lower: Date | null, upper: Date | null): boolean =>
		input.coveringPublishedAt.some(
			(at) =>
				(lower === null || at.getTime() >= lower.getTime()) &&
				(upper === null || at.getTime() < upper.getTime())
		);

	// The removal first: it is the live obligation, and only one badge is shown.
	if (input.endedAt && !covers(input.endedAt, null)) return 'removal-unannounced';
	if (!covers(input.startedAt, input.endedAt)) return 'addition-unannounced';
	return null;
}

export async function listSubprocessorsForAdmin(db: Db): Promise<AdminSubprocessor[]> {
	const rows = await db
		.select()
		.from(subprocessor)
		.orderBy(asc(subprocessor.position), asc(subprocessor.name));
	if (rows.length === 0) return [];

	const translations = await db
		.select()
		.from(subprocessorTranslation)
		.where(
			inArray(
				subprocessorTranslation.subprocessorId,
				rows.map((row) => row.id)
			)
		);

	// The same predicate `listPublicUpdates` uses, and for the same reason: a
	// draft or scheduled post has told nobody anything yet.
	const covering = await db
		.select({
			subprocessorId: updatePostSubprocessor.subprocessorId,
			publishedAt: updatePost.publishedAt
		})
		.from(updatePostSubprocessor)
		.innerJoin(updatePost, eq(updatePost.id, updatePostSubprocessor.postId))
		.where(livePost());

	return rows.map((row) => ({
		id: row.id,
		slug: row.slug,
		name: row.name,
		legalEntity: row.legalEntity,
		country: row.country,
		region: row.region,
		domain: row.domain,
		logo: logoOf(row),
		hostingProvider: row.hostingProvider,
		dpaUrl: row.dpaUrl,
		startedAt: row.startedAt,
		endedAt: row.endedAt,
		published: row.published,
		position: row.position,
		updatedAt: row.updatedAt,
		translations: translations
			.filter((item) => item.subprocessorId === row.id)
			.map((item) => ({
				locale: item.locale,
				purpose: item.purpose,
				dataCategories: item.dataCategories
			})),
		coverage: noticeCoverage({
			published: row.published,
			startedAt: row.startedAt,
			endedAt: row.endedAt,
			coveringPublishedAt: covering
				.filter((item) => item.subprocessorId === row.id)
				.map((item) => item.publishedAt)
				.filter((publishedAt): publishedAt is Date => publishedAt !== null)
		})
	}));
}

/**
 * Just enough to render a picker. The update editor links posts to
 * subprocessors by id, and `listSubprocessorsForAdmin` would charge that
 * checkbox list for every translation and for the notice-coverage join — work
 * only the subprocessor list page displays.
 */
export async function listSubprocessorOptions(
	db: Db
): Promise<{ id: string; slug: string; name: string }[]> {
	return db
		.select({ id: subprocessor.id, slug: subprocessor.slug, name: subprocessor.name })
		.from(subprocessor)
		.orderBy(asc(subprocessor.position), asc(subprocessor.name));
}

export async function getSubprocessorForAdmin(
	db: Db,
	id: string
): Promise<AdminSubprocessor | null> {
	return (await listSubprocessorsForAdmin(db)).find((row) => row.id === id) ?? null;
}

/**
 * A new subprocessor goes last unless told otherwise: at position 0 it would
 * sort among the first rows by name, a place nobody chose. Two creates at once
 * can share a position, which the name then orders.
 */
export async function createSubprocessor(db: Db, input: NewSubprocessor): Promise<string> {
	const [row] = await db
		.insert(subprocessor)
		.values({
			...input,
			position:
				input.position ??
				sql`(SELECT coalesce(max(${subprocessor.position}) + 1, 0) FROM ${subprocessor})`
		})
		.returning({ id: subprocessor.id });

	if (!row) throw new Error('failed to insert subprocessor');
	return row.id;
}

export async function updateSubprocessor(
	db: Db,
	id: string,
	input: Partial<Omit<NewSubprocessor, 'position'> & { published: boolean }>
): Promise<boolean> {
	const changed = await db
		.update(subprocessor)
		.set({ ...input, updatedAt: new Date() })
		.where(eq(subprocessor.id, id))
		.returning({ id: subprocessor.id });
	return changed.length > 0;
}

/**
 * Writes `position = index` for each id. It does not touch `updatedAt`: the
 * order is the list's, not a change to any one subprocessor, so an editor open
 * on one of them is not made stale by somebody dragging the list.
 */
export async function reorderSubprocessors(db: Db, ids: readonly string[]): Promise<void> {
	for (const [position, id] of ids.entries()) {
		await db.update(subprocessor).set({ position }).where(eq(subprocessor.id, id));
	}
}

export async function deleteSubprocessor(db: Db, id: string): Promise<boolean> {
	const gone = await db
		.delete(subprocessor)
		.where(eq(subprocessor.id, id))
		.returning({ id: subprocessor.id });
	return gone.length > 0;
}

export async function setSubprocessorTranslation(
	db: Db,
	subprocessorId: string,
	locale: string,
	values: { purpose: string; dataCategories: string }
): Promise<void> {
	await db
		.insert(subprocessorTranslation)
		.values({ subprocessorId, locale, ...values })
		.onConflictDoUpdate({
			target: [subprocessorTranslation.subprocessorId, subprocessorTranslation.locale],
			set: values
		});
}

/**
 * A stored logo as the serving route needs it: the object, its type, and
 * whether the portal lists its subprocessor in any of `locales`
 * (`shownSubprocessor`), which decides who may see it.
 */
export async function getSubprocessorLogo(db: Db, id: string, locales: readonly string[]) {
	const [row] = await db
		.select({
			storageKey: subprocessor.logoStorageKey,
			contentType: subprocessor.logoContentType,
			sha256: subprocessor.logoSha256,
			shown: sql<boolean>`coalesce(${shownSubprocessor(locales)}, false)`
		})
		.from(subprocessor)
		.where(eq(subprocessor.id, id));
	return row ?? null;
}

export interface StoredLogo {
	storageKey: string;
	contentType: string;
	sha256: string;
	source: 'uploaded' | 'fetched';
}

/**
 * Sets or removes a subprocessor's logo and returns the storage key it
 * replaced, if any, for the caller to discard once the write has committed.
 * Null when there is no such subprocessor.
 */
export async function setSubprocessorLogo(
	db: Db,
	id: string,
	logo: StoredLogo | null
): Promise<{ replaced: string | null } | null> {
	const [before] = await db
		.select({ key: subprocessor.logoStorageKey })
		.from(subprocessor)
		.where(eq(subprocessor.id, id));
	if (!before) return null;
	await db
		.update(subprocessor)
		.set({
			logoStorageKey: logo?.storageKey ?? null,
			logoContentType: logo?.contentType ?? null,
			logoSha256: logo?.sha256 ?? null,
			logoSource: logo?.source ?? null,
			updatedAt: new Date()
		})
		.where(eq(subprocessor.id, id));
	return { replaced: before.key };
}
