import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { AnnouncedChange } from '../../content-types';
import { pickTranslation } from '../../i18n/locale';
import { lastPosition, writeOrder } from './positions';
import { hasTranslation } from './translated';
import { livePost } from './updates';
import type { Db } from '../db';
import { contentDate } from './content-date';
import {
	subprocessor,
	subprocessorTranslation,
	updatePost,
	updatePostSubprocessor
} from '../db/schema';

export const logoDigestVersion = (sha256: string) => sha256.slice(0, 12);

export function subprocessorLogoUrl(id: string, sha256: string): string {
	return `/api/subprocessors/${id}/logo?v=${logoDigestVersion(sha256)}`;
}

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

export function publishedSubprocessor() {
	return eq(subprocessor.published, true);
}

/** A row with no translation in `locales` is listed nowhere, so every public read uses this. */
export function shownSubprocessor(locales: readonly string[]) {
	return and(
		publishedSubprocessor(),
		hasTranslation(subprocessorTranslation.subprocessorId, subprocessor.id, locales)
	);
}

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
	ownerStaffId: string | null;
	reviewIntervalDays: number | null;
	reviewedAt: Date | null;
	domain: string | null;
	logo: SubprocessorLogo | null;
	published: boolean;
	position: number;
	updatedAt: Date;
	translations: { locale: string; purpose: string; dataCategories: string }[];
	coverage: NoticeCoverage;
}

export type NoticeCoverage = 'addition-unannounced' | 'removal-unannounced' | null;

/** Callers must pass live posts only: a draft or scheduled post has told nobody anything. */
export function noticeCoverage(input: {
	published: boolean;
	endedAt: Date | null;
	announced: readonly AnnouncedChange[];
}): NoticeCoverage {
	if (!input.published) return null;

	if (input.endedAt && !input.announced.includes('removed')) return 'removal-unannounced';
	if (!input.announced.includes('added')) return 'addition-unannounced';
	return null;
}

export async function listSubprocessorsForAdmin(
	db: Db,
	only: { id?: string } = {}
): Promise<AdminSubprocessor[]> {
	const rows = await db
		.select()
		.from(subprocessor)
		.where(only.id ? eq(subprocessor.id, only.id) : undefined)
		.orderBy(asc(subprocessor.position), asc(subprocessor.name));
	if (rows.length === 0) return [];
	const ids = rows.map((row) => row.id);

	const [translations, covering] = await Promise.all([
		db
			.select()
			.from(subprocessorTranslation)
			.where(inArray(subprocessorTranslation.subprocessorId, ids)),
		db
			.select({
				subprocessorId: updatePostSubprocessor.subprocessorId,
				direction: updatePostSubprocessor.direction
			})
			.from(updatePostSubprocessor)
			.innerJoin(updatePost, eq(updatePost.id, updatePostSubprocessor.postId))
			.where(and(livePost(), inArray(updatePostSubprocessor.subprocessorId, ids)))
	]);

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
		ownerStaffId: row.ownerStaffId,
		reviewIntervalDays: row.reviewIntervalDays,
		reviewedAt: row.reviewedAt,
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
			endedAt: row.endedAt,
			announced: covering
				.filter((item) => item.subprocessorId === row.id)
				.map((item) => item.direction as AnnouncedChange)
		})
	}));
}

export async function listSubprocessorOptions(
	db: Db
): Promise<{ id: string; slug: string; name: string; endedAt: Date | null }[]> {
	return db
		.select({
			id: subprocessor.id,
			slug: subprocessor.slug,
			name: subprocessor.name,
			endedAt: subprocessor.endedAt
		})
		.from(subprocessor)
		.orderBy(asc(subprocessor.position), asc(subprocessor.name));
}

export async function getSubprocessorForAdmin(
	db: Db,
	id: string
): Promise<AdminSubprocessor | null> {
	return (await listSubprocessorsForAdmin(db, { id }))[0] ?? null;
}

export async function createSubprocessor(db: Db, input: NewSubprocessor): Promise<string> {
	const [row] = await db
		.insert(subprocessor)
		.values({ ...input, position: input.position ?? lastPosition(subprocessor.position) })
		.returning({ id: subprocessor.id });

	if (!row) throw new Error('failed to insert subprocessor');
	return row.id;
}

export async function updateSubprocessor(
	db: Db,
	id: string,
	input: Partial<
		Omit<NewSubprocessor, 'position'> & {
			published: boolean;
			ownerStaffId: string | null;
			reviewIntervalDays: number | null;
			reviewedAt: Date;
			reviewedByStaffId: string;
		}
	>
): Promise<boolean> {
	const now = new Date();
	const changed = await db
		.update(subprocessor)
		.set({
			...input,
			updatedAt: now,
			contentChangedAt: contentDate(subprocessor.contentChangedAt, now, [
				[subprocessor.slug, input.slug],
				[subprocessor.name, input.name],
				[subprocessor.legalEntity, input.legalEntity],
				[subprocessor.country, input.country],
				[subprocessor.region, input.region],
				[subprocessor.domain, input.domain],
				[subprocessor.hostingProvider, input.hostingProvider],
				[subprocessor.dpaUrl, input.dpaUrl],
				[subprocessor.startedAt, input.startedAt],
				[subprocessor.endedAt, input.endedAt],
				[subprocessor.published, input.published]
			])
		})
		.where(eq(subprocessor.id, id))
		.returning({ id: subprocessor.id });
	return changed.length > 0;
}

export async function touchSubprocessor(db: Db, id: string): Promise<void> {
	const now = new Date();
	await db
		.update(subprocessor)
		.set({ updatedAt: now, contentChangedAt: now })
		.where(eq(subprocessor.id, id));
}

/** The caller holds a lock on every row. */
export const reorderSubprocessors = (db: Db, ids: readonly string[]) =>
	writeOrder(db, subprocessor, ids);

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

export async function setSubprocessorLogo(
	db: Db,
	id: string,
	logo: StoredLogo | null
): Promise<void> {
	const now = new Date();
	await db
		.update(subprocessor)
		.set({
			logoStorageKey: logo?.storageKey ?? null,
			logoContentType: logo?.contentType ?? null,
			logoSha256: logo?.sha256 ?? null,
			logoSource: logo?.source ?? null,
			updatedAt: now,
			contentChangedAt: now
		})
		.where(eq(subprocessor.id, id));
}
