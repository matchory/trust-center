import { and, asc, eq, inArray, notInArray } from 'drizzle-orm';
import {
	SHOWN_CONTROL_STATUSES,
	type ControlStatus,
	type ShownControlStatus
} from '../../content-types';
import { pickTranslation } from '../../i18n/locale';
import { groupByKey } from '../collections';
import type { Db } from '../db';
import { contentDate } from './content-date';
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
import { publicDocument } from './documents';
import { lastPosition, positionAfterMove, writeOrder } from './positions';

export interface PublicControlEvidence {
	id: string;
	slug: string;
	title: string;
	titleFallbackLocale: string | null;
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
	inPlace: number;
}

export function publishedControl() {
	return eq(control.published, true);
}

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
		// Naming a gated document here would leak its existence and title.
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
			.where(and(inArray(controlEvidence.controlId, controlIds), publicDocument()))
	]);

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
				linked.push({
					id: item.documentId,
					slug: item.slug,
					title: pickedDocTitle.value,
					titleFallbackLocale: pickedDocTitle.isFallback ? pickedDocTitle.locale : null
				});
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
	ownerStaffId: string | null;
	reviewIntervalDays: number | null;
	reviewedAt: Date | null;
	updatedAt: Date;
}

export async function listControlsForAdmin(
	db: Db,
	only: { id?: string; groupId?: string } = {}
): Promise<AdminControl[]> {
	const rows = await db
		.select()
		.from(control)
		.where(
			and(
				only.id ? eq(control.id, only.id) : undefined,
				only.groupId ? eq(control.groupId, only.groupId) : undefined
			)
		)
		.orderBy(asc(control.position), asc(control.slug));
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
			ownerStaffId: row.ownerStaffId,
			reviewIntervalDays: row.reviewIntervalDays,
			reviewedAt: row.reviewedAt,
			updatedAt: row.updatedAt
		};
	});
}

export async function getControlForAdmin(db: Db, id: string): Promise<AdminControl | null> {
	return (await listControlsForAdmin(db, { id }))[0] ?? null;
}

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
			position: input.position ?? lastPosition(control.position, control.groupId, input.groupId)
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
		ownerStaffId: string | null;
		reviewIntervalDays: number | null;
		reviewedAt: Date;
		reviewedByStaffId: string;
	}>
): Promise<boolean> {
	const now = new Date();
	const changed = await db
		.update(control)
		.set({
			...input,
			updatedAt: now,
			contentChangedAt: contentDate(control.contentChangedAt, now, [
				[control.slug, input.slug],
				[control.groupId, input.groupId],
				[control.status, input.status],
				[control.published, input.published]
			]),
			...(input.groupId !== undefined && {
				position: positionAfterMove(control.position, control.groupId, input.groupId)
			})
		})
		.where(eq(control.id, id))
		.returning({ id: control.id });
	return changed.length > 0;
}

export async function touchControl(db: Db, id: string): Promise<void> {
	const now = new Date();
	await db.update(control).set({ updatedAt: now, contentChangedAt: now }).where(eq(control.id, id));
}

/** The caller holds a lock on every row. */
export const reorderControls = (db: Db, groupId: string, ids: readonly string[]) =>
	writeOrder(db, control, ids, eq(control.groupId, groupId));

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
 * By difference. Deleting and re-inserting a link that stays deadlocks with a document's delete:
 * its cascade waits for the deleted row, the re-insert's foreign-key check for the document.
 */
export async function setControlEvidence(
	db: Db,
	controlId: string,
	documentIds: readonly string[]
): Promise<void> {
	await db.transaction(async (tx) => {
		const wanted = [...new Set(documentIds)];
		const removed = await tx
			.delete(controlEvidence)
			.where(
				wanted.length > 0
					? and(
							eq(controlEvidence.controlId, controlId),
							notInArray(controlEvidence.documentId, wanted)
						)
					: eq(controlEvidence.controlId, controlId)
			)
			.returning({ documentId: controlEvidence.documentId });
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
		if (added.length > 0 || removed.length > 0) {
			await tx
				.update(control)
				.set({ contentChangedAt: new Date() })
				.where(eq(control.id, controlId));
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
