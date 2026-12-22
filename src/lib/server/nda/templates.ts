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

/** A version that has been signed cannot change; the operator publishes a new one. */
export class VersionImmutable extends Error {}

/** §5.2: a version is effective only when every enabled locale has a body. */
export class VersionIncomplete extends Error {}

/** The same slug shape every other content type uses. */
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
	/** The version an operation's `expectedUpdatedAt` is checked against. */
	updatedAt: Date;
	locales: string[];
}

export interface AdminTemplateRow {
	id: string;
	slug: string;
	updatedAt: Date;
	names: Record<string, string>;
	effectiveVersionNumber: number | null;
	/** Enabled locales the newest published version has no body for (§5.2). */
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
	// The translation is part of the template as an operation sees it, so
	// editing it moves the version a concurrent caller's `expectedUpdatedAt`
	// is compared with.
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

/**
 * Takes one published version out of force: the column `effectiveVersion`
 * filters on. Answers whether a row changed, so a second submit of the same
 * form — the version is already retired — records nothing in a log that is
 * append-only. A draft is never
 * matched: retired before it was published, it could be published later and
 * still never be in force.
 */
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

/**
 * The next version number for this family. Under READ COMMITTED — the
 * default, and what `createDb` leaves in place — a plain transaction does not
 * stop two concurrent calls both reading the same max and both inserting the
 * same next number: it only bundles the read and the write atomically for
 * *this* call, not against a concurrent one. What actually serializes two
 * operators is the `SELECT ... FOR UPDATE` on the template row below, which
 * makes the second call block until the first commits and then re-read the
 * now-higher max; `nda_template_version_template_id_version_unique` is the
 * backstop if anything ever bypasses this function.
 */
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

/**
 * Validates against the subset *before* storing, so a body that cannot be
 * rendered never becomes a version somebody is asked to sign. The hash is over
 * the stored bytes, which is what the acceptance record pins.
 */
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

/**
 * All-or-nothing (§5.2). `locales` is the *enabled* set, passed in rather than
 * read from config: a module that needs a configured environment to answer a
 * question about rows is untestable, and the route owns that lookup.
 */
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

		// The database's clock, not the application's. `effectiveVersion` asks
		// `effective_from <= now()` in Postgres, so stamping this from Node makes
		// the comparison span two clocks: with the database even milliseconds
		// behind, a version just published is briefly not yet in force — and
		// nobody can be shown the agreement they were just told to sign.
		await tx
			.update(ndaTemplateVersion)
			.set({ effectiveFrom: sql`now()`, updatedAt: new Date() })
			.where(eq(ndaTemplateVersion.id, versionId));
	});
}

/**
 * Which of these agreements can be accepted now: they have an effective version.
 * One without gives its holder nothing to do, so every reader that asks
 * somebody to accept — the portal, the reminder, the console — asks this first.
 */
export async function signableAgreements(
	db: Db,
	templateIds: Iterable<string>,
	locales: readonly string[]
): Promise<Set<string>> {
	const signable = new Set<string>();
	for (const templateId of new Set(templateIds)) {
		if (await effectiveVersion(db, templateId, locales)) signable.add(templateId);
	}
	return signable;
}

/**
 * The one answer to "which version is in force": of the published, unretired
 * versions, newest `effective_from` first, the first with a body in every
 * enabled locale (§5.2). `effectiveVersion` decides what a requester signs and
 * the console says what is in force; both read it here, so the two can never
 * name different versions. `blocked` is what the newest candidate lacks when
 * none is complete, so a page can name it.
 */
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

/**
 * The version a requester would be shown right now: published, in force, not
 * retired, and complete in every enabled locale.
 *
 * Completeness is re-checked here rather than trusted from publish, because
 * `LOCALES` can gain a locale after a version was published. §5.2 requires that
 * to surface rather than leave a requester on an "unavailable" page while
 * `acceptance_due_at` ticks down with nobody told.
 */
export async function effectiveVersion(
	db: Db,
	templateId: string,
	locales: readonly string[]
): Promise<EffectiveVersion | null> {
	const candidates = await db
		.select({ id: ndaTemplateVersion.id, version: ndaTemplateVersion.version })
		.from(ndaTemplateVersion)
		.where(
			and(
				eq(ndaTemplateVersion.templateId, templateId),
				isNull(ndaTemplateVersion.retiredAt),
				lte(ndaTemplateVersion.effectiveFrom, sql`now()`)
			)
		)
		.orderBy(desc(ndaTemplateVersion.effectiveFrom));

	if (candidates.length === 0) return null;

	// `(versionId, locale)` is the whole completeness question; `bodyMd` is only
	// needed to render, and three of this function's four callers never look at
	// it. Reading every candidate's full body put a table scan's worth of
	// contract text on the gated download path, where `validAcceptance` calls in.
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

	const { winner } = versionInForce(candidates, localesByVersion, locales);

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

	// Three batched queries, not three per row — the same shape `listGroups` uses.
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
			// Newest publication first, as `effectiveVersion` reads them.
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
		// The version `effectiveVersion` puts in force, by the same helper: a
		// page saying "version 3 in force" while the click-through renders
		// version 2 is the invisible failure §5.2 exists to prevent.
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
