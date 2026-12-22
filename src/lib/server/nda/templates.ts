import { slugField } from '../slug';
import { createHash } from 'node:crypto';
import { and, asc, desc, eq, inArray, isNotNull, isNull, lte, max, sql } from 'drizzle-orm';
import { z } from 'zod';
import { parseAgreementBody } from '../../markdown/subset';
import { groupByKey } from '../collections';
import {
	ndaTemplate,
	ndaTemplateBody,
	ndaTemplateTranslation,
	ndaTemplateVersion
} from '../db/schema';
import type { Db } from '../db';

export class VersionImmutable extends Error {}

export class VersionIncomplete extends Error {}

export const templateSchema = z.object({
	slug: slugField
});

export type TemplateInput = z.output<typeof templateSchema>;

export interface TemplateVersionRow {
	id: string;
	version: number;
	effectiveFrom: Date | null;
	firstAcceptedAt: Date | null;
	retiredAt: Date | null;
	updatedAt: Date;
	locales: string[];
}

export interface AdminTemplateRow {
	id: string;
	slug: string;
	updatedAt: Date;
	names: Record<string, string>;
	effectiveVersionNumber: number | null;
	blockedLocales: string[];
}

export interface AdminTemplateDetail extends AdminTemplateRow {
	descriptions: Record<string, string>;
	versions: TemplateVersionRow[];
}

export interface EffectiveVersion {
	versionId: string;
	version: number;
	bodies: Record<string, { bodyMd: string; sha256: string }>;
}

function sha256Of(body: string): string {
	return createHash('sha256').update(body, 'utf8').digest('hex');
}

export async function createTemplate(db: Db, input: TemplateInput): Promise<string> {
	const [row] = await db
		.insert(ndaTemplate)
		.values({ slug: input.slug })
		.returning({ id: ndaTemplate.id });

	if (!row) throw new Error('failed to create template');
	return row.id;
}

export async function updateTemplate(db: Db, id: string, input: TemplateInput): Promise<boolean> {
	const changed = await db
		.update(ndaTemplate)
		.set({ slug: input.slug, updatedAt: new Date() })
		.where(eq(ndaTemplate.id, id))
		.returning({ id: ndaTemplate.id });
	return changed.length > 0;
}

export async function setTemplateTranslation(
	db: Db,
	id: string,
	locale: string,
	values: { name: string; description: string | null }
): Promise<void> {
	// Editing a translation moves the version `expectedUpdatedAt` is checked against.
	await db.transaction(async (tx) => {
		await tx
			.insert(ndaTemplateTranslation)
			.values({ templateId: id, locale, ...values })
			.onConflictDoUpdate({
				target: [ndaTemplateTranslation.templateId, ndaTemplateTranslation.locale],
				set: values
			});
		await tx.update(ndaTemplate).set({ updatedAt: new Date() }).where(eq(ndaTemplate.id, id));
	});
}

/** Never matches a draft: retired and then published, it could never be in force. */
export async function retireVersion(
	db: Db,
	templateId: string,
	versionId: string
): Promise<boolean> {
	const rows = await db
		.update(ndaTemplateVersion)
		.set({ retiredAt: sql`now()`, updatedAt: new Date() })
		.where(
			and(
				eq(ndaTemplateVersion.id, versionId),
				eq(ndaTemplateVersion.templateId, templateId),
				isNotNull(ndaTemplateVersion.effectiveFrom),
				isNull(ndaTemplateVersion.retiredAt)
			)
		)
		.returning({ id: ndaTemplateVersion.id });
	return rows.length > 0;
}

/** The row lock serialises concurrent callers, who would otherwise read the same highest version. */
export async function createVersion(
	db: Db,
	templateId: string
): Promise<{ versionId: string; version: number }> {
	return db.transaction(async (tx) => {
		await tx.select().from(ndaTemplate).where(eq(ndaTemplate.id, templateId)).for('update');

		const [current] = await tx
			.select({ highest: max(ndaTemplateVersion.version) })
			.from(ndaTemplateVersion)
			.where(eq(ndaTemplateVersion.templateId, templateId));

		const version = (current?.highest ?? 0) + 1;

		const [row] = await tx
			.insert(ndaTemplateVersion)
			.values({ templateId, version })
			.returning({ id: ndaTemplateVersion.id });

		if (!row) throw new Error('failed to create version');
		return { versionId: row.id, version };
	});
}

export async function setVersionBody(
	db: Db,
	versionId: string,
	locale: string,
	bodyMd: string
): Promise<{ sha256: string }> {
	parseAgreementBody(bodyMd);

	return db.transaction(async (tx) => {
		const [version] = await tx
			.select({ firstAcceptedAt: ndaTemplateVersion.firstAcceptedAt })
			.from(ndaTemplateVersion)
			.where(eq(ndaTemplateVersion.id, versionId))
			.limit(1);

		if (!version) throw new Error('no such version');
		if (version.firstAcceptedAt) {
			throw new VersionImmutable('this version has been accepted and can no longer be edited');
		}

		const sha256 = sha256Of(bodyMd);

		await tx
			.insert(ndaTemplateBody)
			.values({ versionId, locale, bodyMd, sha256 })
			.onConflictDoUpdate({
				target: [ndaTemplateBody.versionId, ndaTemplateBody.locale],
				set: { bodyMd, sha256 }
			});
		await tx
			.update(ndaTemplateVersion)
			.set({ updatedAt: new Date() })
			.where(eq(ndaTemplateVersion.id, versionId));

		return { sha256 };
	});
}

export async function publishVersion(
	db: Db,
	versionId: string,
	locales: readonly string[]
): Promise<void> {
	await db.transaction(async (tx) => {
		const bodies = await tx
			.select({ locale: ndaTemplateBody.locale })
			.from(ndaTemplateBody)
			.where(eq(ndaTemplateBody.versionId, versionId));

		const have = new Set(bodies.map((row) => row.locale));
		const missing = locales.filter((locale) => !have.has(locale));

		if (missing.length > 0) throw new VersionIncomplete(`no body for: ${missing.join(', ')}`);

		// The database's clock, which `effectiveVersion` compares with: Node's could run ahead of it.
		await tx
			.update(ndaTemplateVersion)
			.set({ effectiveFrom: sql`now()`, updatedAt: new Date() })
			.where(eq(ndaTemplateVersion.id, versionId));
	});
}

export async function signableAgreements(
	db: Db,
	templateIds: Iterable<string>,
	locales: readonly string[]
): Promise<Set<string>> {
	return new Set((await versionsInForce(db, [...new Set(templateIds)], locales)).keys());
}

/** The one rule for both what a requester signs and what the console says is in force. */
function versionInForce<V extends { id: string }>(
	candidatesNewestFirst: readonly V[],
	localesByVersion: Map<string, readonly { locale: string }[]>,
	locales: readonly string[]
): { winner: V | null; blocked: string[] } {
	let blocked: string[] = [];
	for (const candidate of candidatesNewestFirst) {
		const found = new Set((localesByVersion.get(candidate.id) ?? []).map((row) => row.locale));
		const missing = locales.filter((locale) => !found.has(locale));
		if (missing.length === 0) return { winner: candidate, blocked: [] };
		if (blocked.length === 0) blocked = missing;
	}
	return { winner: null, blocked };
}

/** Completeness is re-checked because `LOCALES` can gain a locale after a version is published. */
export async function versionsInForce(
	db: Db,
	templateIds: readonly string[],
	locales: readonly string[]
): Promise<Map<string, { id: string; version: number }>> {
	const inForce = new Map<string, { id: string; version: number }>();
	if (templateIds.length === 0) return inForce;

	const candidates = await db
		.select({
			id: ndaTemplateVersion.id,
			templateId: ndaTemplateVersion.templateId,
			version: ndaTemplateVersion.version
		})
		.from(ndaTemplateVersion)
		.where(
			and(
				inArray(ndaTemplateVersion.templateId, [...templateIds]),
				isNull(ndaTemplateVersion.retiredAt),
				lte(ndaTemplateVersion.effectiveFrom, sql`now()`)
			)
		)
		.orderBy(desc(ndaTemplateVersion.effectiveFrom));
	if (candidates.length === 0) return inForce;

	const present = await db
		.select({ versionId: ndaTemplateBody.versionId, locale: ndaTemplateBody.locale })
		.from(ndaTemplateBody)
		.where(
			inArray(
				ndaTemplateBody.versionId,
				candidates.map((row) => row.id)
			)
		);
	const localesByVersion = groupByKey(present, (row) => row.versionId);

	for (const [templateId, newestFirst] of groupByKey(candidates, (row) => row.templateId)) {
		const { winner } = versionInForce(newestFirst, localesByVersion, locales);
		if (winner) inForce.set(templateId, winner);
	}
	return inForce;
}

export async function effectiveVersion(
	db: Db,
	templateId: string,
	locales: readonly string[]
): Promise<EffectiveVersion | null> {
	const winner = (await versionsInForce(db, [templateId], locales)).get(templateId);
	if (!winner) return null;

	const bodyRows = await db
		.select()
		.from(ndaTemplateBody)
		.where(eq(ndaTemplateBody.versionId, winner.id));

	const bodies: Record<string, { bodyMd: string; sha256: string }> = {};
	for (const row of bodyRows) bodies[row.locale] = { bodyMd: row.bodyMd, sha256: row.sha256 };

	return { versionId: winner.id, version: winner.version, bodies };
}

export async function listTemplates(
	db: Db,
	locales: readonly string[]
): Promise<AdminTemplateRow[]> {
	const rows = await db.select().from(ndaTemplate).orderBy(asc(ndaTemplate.slug));
	if (rows.length === 0) return [];

	const ids = rows.map((row) => row.id);

	const [names, versions, bodies] = await Promise.all([
		db.select().from(ndaTemplateTranslation).where(inArray(ndaTemplateTranslation.templateId, ids)),
		db
			.select({
				id: ndaTemplateVersion.id,
				templateId: ndaTemplateVersion.templateId,
				version: ndaTemplateVersion.version
			})
			.from(ndaTemplateVersion)
			.where(
				and(
					inArray(ndaTemplateVersion.templateId, ids),
					isNull(ndaTemplateVersion.retiredAt),
					lte(ndaTemplateVersion.effectiveFrom, sql`now()`)
				)
			)
			.orderBy(desc(ndaTemplateVersion.effectiveFrom)),
		db
			.select({ versionId: ndaTemplateBody.versionId, locale: ndaTemplateBody.locale })
			.from(ndaTemplateBody)
			.innerJoin(ndaTemplateVersion, eq(ndaTemplateVersion.id, ndaTemplateBody.versionId))
			.where(inArray(ndaTemplateVersion.templateId, ids))
	]);

	const nameRows = groupByKey(names, (row) => row.templateId);
	const versionRows = groupByKey(versions, (row) => row.templateId);
	const localeRows = groupByKey(bodies, (row) => row.versionId);

	return rows.map((row) => {
		const { winner, blocked: blockedLocales } = versionInForce(
			versionRows.get(row.id) ?? [],
			localeRows,
			locales
		);
		const effectiveVersionNumber = winner?.version ?? null;

		return {
			id: row.id,
			slug: row.slug,
			updatedAt: row.updatedAt,
			names: Object.fromEntries((nameRows.get(row.id) ?? []).map((n) => [n.locale, n.name])),
			effectiveVersionNumber,
			blockedLocales
		};
	});
}

export async function getTemplate(
	db: Db,
	id: string,
	locales: readonly string[]
): Promise<AdminTemplateDetail | null> {
	const row = (await listTemplates(db, locales)).find((entry) => entry.id === id);
	if (!row) return null;

	const [translations, versions, bodies] = await Promise.all([
		db.select().from(ndaTemplateTranslation).where(eq(ndaTemplateTranslation.templateId, id)),
		db
			.select()
			.from(ndaTemplateVersion)
			.where(eq(ndaTemplateVersion.templateId, id))
			.orderBy(desc(ndaTemplateVersion.version)),
		db
			.select({ versionId: ndaTemplateBody.versionId, locale: ndaTemplateBody.locale })
			.from(ndaTemplateBody)
			.innerJoin(ndaTemplateVersion, eq(ndaTemplateVersion.id, ndaTemplateBody.versionId))
			.where(eq(ndaTemplateVersion.templateId, id))
	]);

	const localesByVersion = groupByKey(bodies, (entry) => entry.versionId);

	return {
		...row,
		descriptions: Object.fromEntries(
			translations
				.filter((entry) => entry.description !== null)
				.map((entry) => [entry.locale, entry.description!])
		),
		versions: versions.map((version) => ({
			id: version.id,
			version: version.version,
			effectiveFrom: version.effectiveFrom,
			firstAcceptedAt: version.firstAcceptedAt,
			retiredAt: version.retiredAt,
			updatedAt: version.updatedAt,
			locales: (localesByVersion.get(version.id) ?? []).map((entry) => entry.locale).sort()
		}))
	};
}
