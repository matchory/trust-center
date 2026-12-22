import { and, asc, count, eq, gt, inArray, isNull, notInArray, sql } from 'drizzle-orm';
import { nameOf } from '../../admin/names';
import { groupByKey } from '../collections';
import { getConfig } from '../config';
import { lastPosition, writeOrder } from '../content/positions';
import {
	accessGrant,
	accessGrantGroup,
	accessGroup,
	accessGroupTranslation,
	document,
	documentGroup
} from '../db/schema';
import { pgErrorCode } from '../db/errors';
import { ScopeGroupInUse } from './scope';
import type { Db } from '../db';

export interface AdminGroupRow {
	id: string;
	slug: string;
	position: number;
	names: Record<string, string>;
	documentCount: number;
	ndaTemplateId: string | null;
}

export interface AdminGroupDetail extends AdminGroupRow {
	descriptions: Record<string, string>;
	documentIds: string[];
	updatedAt: Date;
}

export async function listGroups(db: Db): Promise<AdminGroupRow[]> {
	const rows = await db
		.select()
		.from(accessGroup)
		.orderBy(asc(accessGroup.position), asc(accessGroup.slug));

	if (rows.length === 0) return [];

	const ids = rows.map((row) => row.id);

	const [names, counts] = await Promise.all([
		db.select().from(accessGroupTranslation).where(inArray(accessGroupTranslation.groupId, ids)),
		db
			.select({
				groupId: documentGroup.groupId,
				count: sql<number>`count(*)::int`
			})
			.from(documentGroup)
			.where(inArray(documentGroup.groupId, ids))
			.groupBy(documentGroup.groupId)
	]);

	const countByGroup = new Map(counts.map((row) => [row.groupId, row.count]));
	const namesByGroup = groupByKey(names, (name) => name.groupId);

	return rows.map((row) => ({
		id: row.id,
		slug: row.slug,
		position: row.position,
		names: Object.fromEntries(
			(namesByGroup.get(row.id) ?? []).map((name) => [name.locale, name.name])
		),
		documentCount: countByGroup.get(row.id) ?? 0,
		ndaTemplateId: row.ndaTemplateId
	}));
}

export async function groupNames(db: Db, locale: string): Promise<Record<string, string>> {
	const groups = await listGroups(db);
	const { defaultLocale } = getConfig();
	return Object.fromEntries(
		groups.map((group) => [group.id, nameOf(group.names, locale, defaultLocale) ?? group.slug])
	);
}

export async function getGroup(db: Db, id: string): Promise<AdminGroupDetail | null> {
	const [row] = await db.select().from(accessGroup).where(eq(accessGroup.id, id)).limit(1);
	if (!row) return null;

	const [translations, members] = await Promise.all([
		db.select().from(accessGroupTranslation).where(eq(accessGroupTranslation.groupId, id)),
		db.select().from(documentGroup).where(eq(documentGroup.groupId, id))
	]);

	return {
		id: row.id,
		slug: row.slug,
		position: row.position,
		names: Object.fromEntries(translations.map((t) => [t.locale, t.name])),
		ndaTemplateId: row.ndaTemplateId,
		descriptions: Object.fromEntries(
			translations.filter((t) => t.description).map((t) => [t.locale, t.description!])
		),
		documentIds: members.map((member) => member.documentId),
		documentCount: members.length,
		updatedAt: row.updatedAt
	};
}

export async function createGroup(
	db: Db,
	input: { slug: string; position?: number; ndaTemplateId?: string | null }
): Promise<string> {
	const [row] = await db
		.insert(accessGroup)
		.values({
			...input,
			position: input.position ?? lastPosition(accessGroup.position)
		})
		.returning({ id: accessGroup.id });
	if (!row) throw new Error('failed to create access group');
	return row.id;
}

/** `no key update` leaves free the key-share lock a joining document or grant takes on the group. */
export async function lockGroupVersion(
	db: Db,
	id: string,
	expected: string
): Promise<'ok' | 'missing' | 'stale'> {
	const [row] = await db
		.select({ updatedAt: accessGroup.updatedAt })
		.from(accessGroup)
		.where(eq(accessGroup.id, id))
		.for('no key update');
	if (!row) return 'missing';
	return row.updatedAt.toISOString() === expected ? 'ok' : 'stale';
}

export async function touchGroup(db: Db, id: string): Promise<void> {
	await db.update(accessGroup).set({ updatedAt: new Date() }).where(eq(accessGroup.id, id));
}

export async function setGroupAgreement(
	db: Db,
	id: string,
	ndaTemplateId: string | null
): Promise<boolean> {
	const changed = await db
		.update(accessGroup)
		.set({ ndaTemplateId, updatedAt: new Date() })
		.where(eq(accessGroup.id, id))
		.returning({ id: accessGroup.id });
	return changed.length > 0;
}

/**
 * Locked in id order, and not `for update`: an access request takes key shares of its documents in
 * any order. The version moves so that an editor open on a document, which saves all its groups, is stale.
 */
export async function changeGroupMembers(
	db: Db,
	groupId: string,
	add: readonly string[],
	remove: readonly string[]
): Promise<{ added: string[]; removed: string[] }> {
	const ids = [...new Set([...add, ...remove])];
	if (ids.length === 0) return { added: [], removed: [] };
	const locked = await db
		.select({ id: document.id })
		.from(document)
		.where(inArray(document.id, ids))
		.orderBy(asc(document.id))
		.for('no key update');
	const exists = new Set(locked.map((row) => row.id));
	const joining = add.filter((id) => exists.has(id));
	const added =
		joining.length === 0
			? []
			: (
					await db
						.insert(documentGroup)
						.values(joining.map((documentId) => ({ documentId, groupId })))
						.onConflictDoNothing()
						.returning({ id: documentGroup.documentId })
				).map((row) => row.id);
	const removed =
		remove.length === 0
			? []
			: (
					await db
						.delete(documentGroup)
						.where(
							and(
								eq(documentGroup.groupId, groupId),
								inArray(documentGroup.documentId, [...remove])
							)
						)
						.returning({ id: documentGroup.documentId })
				).map((row) => row.id);
	const moved = [...added, ...removed];
	if (moved.length > 0) {
		await db.update(document).set({ updatedAt: new Date() }).where(inArray(document.id, moved));
	}
	return { added, removed };
}

export async function existingDocumentIds(db: Db, ids: readonly string[]): Promise<string[]> {
	if (ids.length === 0) return [];
	const rows = await db
		.select({ id: document.id })
		.from(document)
		.where(inArray(document.id, [...ids]));
	return rows.map((row) => row.id);
}

/** Locks every row in id order, so two reorders queue; `no key update` as in `lockGroupVersion`. */
export async function reorderGroups(
	db: Db,
	ids: readonly string[],
	expected?: readonly string[]
): Promise<'done' | 'unchanged' | 'stale' | 'mismatch'> {
	await db
		.select({ id: accessGroup.id })
		.from(accessGroup)
		.orderBy(asc(accessGroup.id))
		.for('no key update');
	const order = (
		await db
			.select({ id: accessGroup.id })
			.from(accessGroup)
			.orderBy(asc(accessGroup.position), asc(accessGroup.slug))
	).map((row) => row.id);
	if (expected && (expected.length !== order.length || expected.some((id, i) => order[i] !== id))) {
		return 'stale';
	}
	const every = new Set(order);
	if (ids.length !== every.size || new Set(ids).size !== ids.length) return 'mismatch';
	if (!ids.every((id) => every.has(id))) return 'mismatch';
	if (ids.every((id, i) => order[i] === id)) return 'unchanged';
	await writeOrder(db, accessGroup, ids);
	return 'done';
}

/** `running`: neither ended nor waiting on an acceptance, so its holder reads what the group holds. */
export async function groupGrantCounts(
	db: Db,
	id: string,
	now = new Date()
): Promise<{ all: number; running: number }> {
	const running = and(isNull(accessGrant.revokedAt), gt(accessGrant.expiresAt, now));
	const [row] = await db
		.select({ all: count(), running: sql<number>`count(*) FILTER (WHERE ${running})::int` })
		.from(accessGrantGroup)
		.innerJoin(accessGrant, eq(accessGrant.id, accessGrantGroup.grantId))
		.where(eq(accessGrantGroup.groupId, id));
	return row!;
}

/** Postgres reports an explicit ON DELETE RESTRICT as 23001 and NO ACTION as 23503. */
export async function deleteGroup(db: Db, id: string): Promise<boolean> {
	try {
		const deleted = await db
			.delete(accessGroup)
			.where(eq(accessGroup.id, id))
			.returning({ id: accessGroup.id });
		return deleted.length > 0;
	} catch (cause) {
		const code = pgErrorCode(cause);
		if (code === '23001' || code === '23503') {
			throw new ScopeGroupInUse('a grant still includes this group', { cause });
		}
		throw cause;
	}
}

export async function setGroupTranslation(
	db: Db,
	id: string,
	locale: string,
	values: { name: string; description: string | null }
): Promise<void> {
	await db
		.insert(accessGroupTranslation)
		.values({ groupId: id, locale, ...values })
		.onConflictDoUpdate({
			target: [accessGroupTranslation.groupId, accessGroupTranslation.locale],
			set: values
		});
}

export async function documentGroupIds(db: Db, documentId: string): Promise<string[]> {
	const rows = await db
		.select({ groupId: documentGroup.groupId })
		.from(documentGroup)
		.where(eq(documentGroup.documentId, documentId));

	return rows.map((row) => row.groupId);
}

export async function setDocumentGroups(
	db: Db,
	documentId: string,
	groupIds: readonly string[]
): Promise<void> {
	const unique = [...new Set(groupIds)];
	await db.transaction(async (tx) => {
		// One that stays is not touched, or a delete of its group at the same time could deadlock.
		await tx
			.delete(documentGroup)
			.where(
				and(eq(documentGroup.documentId, documentId), notInArray(documentGroup.groupId, unique))
			);
		if (unique.length === 0) return;

		await tx
			.insert(documentGroup)
			.values(unique.map((groupId) => ({ documentId, groupId })))
			.onConflictDoNothing();
	});
}
