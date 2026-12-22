import { and, asc, eq, inArray, notInArray, sql } from 'drizzle-orm';
import {
	SHOWN_CONTROL_STATUSES,
	type ControlStatus,
	type ShownControlStatus
} from '../../content-types';
import { pickTranslation } from '../../i18n/locale';
import { groupByKey } from '../collections';
import type { Db } from '../db';
import {
	control,
	controlEvidence,
	controlGroup,
	controlGroupTranslation,
	controlTranslation,
	document,
	documentTranslation
} from '../db/schema';
import { controlGroups } from './categories';
import { publishedDocument } from './documents';

export interface PublicControlEvidence {
	id: string;
	slug: string;
	title: string;
}

export interface PublicControl {
	id: string;
	slug: string;
	status: ShownControlStatus;
	title: string;
	description: string | null;
	translationLocale: string;
	isTranslationFallback: boolean;
	evidence: PublicControlEvidence[];
}

export interface PublicControlGroup {
	id: string;
	slug: string;
	name: string;
	description: string | null;
	nameLocale: string;
	isNameFallback: boolean;
	controls: PublicControl[];
	/** How many of `controls` are implemented: the "{n} of {m} in place" count. */
	inPlace: number;
}

/** On the portal at all; exported for the search, which must agree with the list. */
export function publishedControl() {
	return eq(control.published, true);
}

/**
 * A control the controls page draws a row for: published and not "not
 * applicable". Listing one would invite the question of why it is missing, and
 * counting it would make "{n} of {m} in place" unreachable (spec §5.5). The
 * list, the search and the section's presence all read this one.
 */
export function shownControl() {
	return and(publishedControl(), inArray(control.status, [...SHOWN_CONTROL_STATUSES]));
}

export async function listPublicControlGroups(
	db: Db,
	opts: { locale: string; defaultLocale: string }
): Promise<PublicControlGroup[]> {
	const rows = await db
		.select({
			groupId: controlGroup.id,
			groupSlug: controlGroup.slug,
			controlId: control.id,
			controlSlug: control.slug,
			status: control.status
		})
		.from(control)
		.innerJoin(controlGroup, eq(control.groupId, controlGroup.id))
		.where(shownControl())
		.orderBy(
			asc(controlGroup.position),
			asc(controlGroup.slug),
			asc(control.position),
			asc(control.slug)
		);

	if (rows.length === 0) return [];

	const controlIds = rows.map((row) => row.controlId);
	const groupIds = [...new Set(rows.map((row) => row.groupId))];

	const [groupNames, titles, evidence] = await Promise.all([
		db
			.select()
			.from(controlGroupTranslation)
			.where(inArray(controlGroupTranslation.groupId, groupIds)),
		db.select().from(controlTranslation).where(inArray(controlTranslation.controlId, controlIds)),
		// Evidence is filtered to publicly visible documents here, in the query.
		// A control may cite a gated document internally; naming one on the
		// portal would leak both its existence and its title.
		db
			.select({
				controlId: controlEvidence.controlId,
				documentId: document.id,
				slug: document.slug,
				locale: documentTranslation.locale,
				title: documentTranslation.title
			})
			.from(controlEvidence)
			.innerJoin(document, eq(controlEvidence.documentId, document.id))
			.innerJoin(documentTranslation, eq(documentTranslation.documentId, document.id))
			.where(
				and(
					inArray(controlEvidence.controlId, controlIds),
					eq(document.tier, 'public'),
					publishedDocument()
				)
			)
	]);

	// Looked up by key rather than filtered per group and per control, so the
	// page's work grows with the rows read rather than with their square.
	const rowsByGroup = groupByKey(rows, (row) => row.groupId);
	const namesByGroup = groupByKey(groupNames, (row) => row.groupId);
	const titlesByControl = groupByKey(titles, (row) => row.controlId);
	const evidenceByControl = groupByKey(evidence, (row) => row.controlId);
	const titlesByDocument = groupByKey(evidence, (row) => row.documentId);

	const result: PublicControlGroup[] = [];

	for (const groupId of groupIds) {
		const groupRows = rowsByGroup.get(groupId) ?? [];
		const picked = pickTranslation(
			(namesByGroup.get(groupId) ?? []).map((row) => ({ locale: row.locale, value: row })),
			opts.locale,
			opts.defaultLocale
		);
		if (!picked) continue;

		const controls: PublicControl[] = [];

		for (const row of groupRows) {
			const pickedTitle = pickTranslation(
				(titlesByControl.get(row.controlId) ?? []).map((translation) => ({
					locale: translation.locale,
					value: translation
				})),
				opts.locale,
				opts.defaultLocale
			);
			if (!pickedTitle) continue;

			const seen = new Set<string>();
			const linked: PublicControlEvidence[] = [];

			for (const item of evidenceByControl.get(row.controlId) ?? []) {
				if (seen.has(item.documentId)) continue;
				const pickedDocTitle = pickTranslation(
					(titlesByDocument.get(item.documentId) ?? []).map((candidate) => ({
						locale: candidate.locale,
						value: candidate.title
					})),
					opts.locale,
					opts.defaultLocale
				);
				if (!pickedDocTitle) continue;

				seen.add(item.documentId);
				linked.push({ id: item.documentId, slug: item.slug, title: pickedDocTitle.value });
			}

			controls.push({
				id: row.controlId,
				slug: row.controlSlug,
				status: row.status as ShownControlStatus,
				title: pickedTitle.value.title,
				description: pickedTitle.value.description,
				translationLocale: pickedTitle.locale,
				isTranslationFallback: pickedTitle.isFallback,
				evidence: linked
			});
		}

		if (controls.length === 0) continue;

		result.push({
			id: groupId,
			slug: groupRows[0]?.groupSlug ?? '',
			name: picked.value.name,
			description: picked.value.description,
			nameLocale: picked.locale,
			isNameFallback: picked.isFallback,
			controls,
			inPlace: controls.filter((item) => item.status === 'implemented').length
		});
	}

	return result;
}

export interface AdminControl {
	id: string;
	slug: string;
	groupId: string;
	status: ControlStatus;
	published: boolean;
	position: number;
	translations: { locale: string; title: string; description: string | null }[];
	titles: Record<string, string>;
	evidenceDocumentIds: string[];
	/** What an operation's `expectedUpdatedAt` is compared with. */
	updatedAt: Date;
}

export async function listControlsForAdmin(db: Db): Promise<AdminControl[]> {
	const rows = await db.select().from(control).orderBy(asc(control.position), asc(control.slug));
	if (rows.length === 0) return [];

	const ids = rows.map((row) => row.id);
	const [translations, evidence] = await Promise.all([
		db.select().from(controlTranslation).where(inArray(controlTranslation.controlId, ids)),
		db.select().from(controlEvidence).where(inArray(controlEvidence.controlId, ids))
	]);

	return rows.map((row) => {
		const mine = translations.filter((translation) => translation.controlId === row.id);
		return {
			id: row.id,
			slug: row.slug,
			groupId: row.groupId,
			status: row.status as ControlStatus,
			published: row.published,
			position: row.position,
			translations: mine.map((t) => ({
				locale: t.locale,
				title: t.title,
				description: t.description
			})),
			titles: Object.fromEntries(mine.map((t) => [t.locale, t.title])),
			evidenceDocumentIds: evidence
				.filter((item) => item.controlId === row.id)
				.map((item) => item.documentId),
			updatedAt: row.updatedAt
		};
	});
}

export async function getControlForAdmin(db: Db, id: string): Promise<AdminControl | null> {
	return (await listControlsForAdmin(db)).find((row) => row.id === id) ?? null;
}

/**
 * The position after every control of the group: a new control, or one moved
 * into the group, goes last rather than at 0, where it would sort among the
 * first by slug, a place nobody chose. Two at once can share a position, which
 * the slug then orders.
 */
const lastIn = (groupId: string) =>
	sql<number>`(SELECT coalesce(max(${control.position}) + 1, 0) FROM ${control} WHERE ${control.groupId} = ${groupId})`;

/** A new control goes last in its group unless told otherwise. */
export async function createControl(
	db: Db,
	input: { slug: string; groupId: string; status?: ControlStatus; position?: number }
): Promise<string> {
	const [row] = await db
		.insert(control)
		.values({
			slug: input.slug,
			groupId: input.groupId,
			status: input.status ?? 'planned',
			position: input.position ?? lastIn(input.groupId)
		})
		.returning({ id: control.id });

	if (!row) throw new Error('failed to insert control');
	return row.id;
}

export async function updateControl(
	db: Db,
	id: string,
	input: Partial<{
		slug: string;
		groupId: string;
		status: ControlStatus;
		published: boolean;
	}>
): Promise<boolean> {
	const changed = await db
		.update(control)
		.set({
			...input,
			updatedAt: new Date(),
			// Moved into another group, it goes last there; its old place would
			// sort it among that group's controls by a number from another list.
			...(input.groupId !== undefined && {
				position: sql`CASE WHEN ${control.groupId} IS DISTINCT FROM ${sql.param(input.groupId, control.groupId)} THEN ${lastIn(input.groupId)} ELSE ${control.position} END`
			})
		})
		.where(eq(control.id, id))
		.returning({ id: control.id });
	return changed.length > 0;
}

/**
 * Writes `position = index` for each id, within the group. It does not touch
 * `updatedAt`: order is the list's, not part of a control's editable version,
 * so reordering never turns an open editor's save into a stale conflict.
 */
export async function reorderControls(
	db: Db,
	groupId: string,
	ids: readonly string[]
): Promise<void> {
	for (const [position, id] of ids.entries()) {
		await db
			.update(control)
			.set({ position })
			.where(and(eq(control.id, id), eq(control.groupId, groupId)));
	}
}

export async function deleteControl(db: Db, id: string): Promise<boolean> {
	const gone = await db.delete(control).where(eq(control.id, id)).returning({ id: control.id });
	return gone.length > 0;
}

export async function setControlTranslation(
	db: Db,
	controlId: string,
	locale: string,
	values: { title: string; description: string | null }
): Promise<void> {
	await db
		.insert(controlTranslation)
		.values({ controlId, locale, ...values })
		.onConflictDoUpdate({
			target: [controlTranslation.controlId, controlTranslation.locale],
			set: values
		});
}

/**
 * Sets the evidence to the complete list the form submits, by difference:
 * only the links that go are deleted, only the new ones inserted.
 *
 * Deleting every link and inserting them again deadlocked against a document's
 * delete: this call held the old (control, document) row it had deleted and
 * waited for the document's key-share lock (the re-insert's foreign-key check),
 * while the document's delete held the document and its cascade waited for
 * that very row. Left alone, a link that stays takes no lock and no check, so
 * neither waits on the other in both directions.
 */
export async function setControlEvidence(
	db: Db,
	controlId: string,
	documentIds: readonly string[]
): Promise<void> {
	await db.transaction(async (tx) => {
		const wanted = [...new Set(documentIds)];
		await tx
			.delete(controlEvidence)
			.where(
				wanted.length > 0
					? and(
							eq(controlEvidence.controlId, controlId),
							notInArray(controlEvidence.documentId, wanted)
						)
					: eq(controlEvidence.controlId, controlId)
			);
		const kept = new Set(
			(
				await tx
					.select({ documentId: controlEvidence.documentId })
					.from(controlEvidence)
					.where(eq(controlEvidence.controlId, controlId))
			).map((row) => row.documentId)
		);
		const added = wanted.filter((documentId) => !kept.has(documentId));
		if (added.length > 0) {
			await tx
				.insert(controlEvidence)
				.values(added.map((documentId) => ({ controlId, documentId })));
		}
	});
}

export interface AdminControlGroup {
	id: string;
	slug: string;
	position: number;
	updatedAt: Date;
	names: Record<string, string>;
	translations: { locale: string; name: string; description: string | null }[];
}

export async function listControlGroups(db: Db): Promise<AdminControlGroup[]> {
	return (await controlGroups.list(db)).map(
		({ id, slug, position, updatedAt, names, translations }) => ({
			id,
			slug,
			position,
			updatedAt,
			names,
			translations
		})
	);
}

export const createControlGroup = controlGroups.create;
export const updateControlGroup = controlGroups.update;
export const deleteControlGroup = controlGroups.delete;

export function setControlGroupTranslation(
	db: Db,
	groupId: string,
	locale: string,
	values: { name: string; description: string | null }
): Promise<void> {
	return controlGroups.setTranslation(db, groupId, locale, values);
}
