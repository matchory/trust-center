import { and, asc, count, eq, inArray, sql } from 'drizzle-orm';
import { groupByKey } from '../collections';
import {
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
	/** Locale → name. A group with no translation in a locale is shown by slug. */
	names: Record<string, string>;
	documentCount: number;
	/** The agreement this group carries, if any (§4.4 — one of the union's two inputs). */
	ndaTemplateId: string | null;
}

export interface AdminGroupDetail extends AdminGroupRow {
	descriptions: Record<string, string>;
	documentIds: string[];
	/** The version its editor saves against. */
	updatedAt: Date;
}

/** Ordered the way the admin list and every picker shows them. */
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

/**
 * Group id → the name to show in `locale`, falling back to the slug. Every page
 * that renders a grant's scope needs exactly this, and resolving it in each
 * `load` is how two surfaces come to disagree about what a group is called.
 */
export async function groupNames(db: Db, locale: string): Promise<Record<string, string>> {
	const groups = await listGroups(db);
	return Object.fromEntries(groups.map((group) => [group.id, group.names[locale] ?? group.slug]));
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
		// Only locales that actually have one: an empty description is absence,
		// not an empty string, and the form must not render `""` as content.
		descriptions: Object.fromEntries(
			translations.filter((t) => t.description).map((t) => [t.locale, t.description!])
		),
		documentIds: members.map((member) => member.documentId),
		documentCount: members.length,
		updatedAt: row.updatedAt
	};
}

/** Without a position, the new group goes after every other. */
export async function createGroup(
	db: Db,
	input: { slug: string; position?: number; ndaTemplateId?: string | null }
): Promise<string> {
	const [row] = await db
		.insert(accessGroup)
		.values({
			...input,
			position:
				input.position ??
				sql`(SELECT coalesce(max(${accessGroup.position}) + 1, 0) FROM ${accessGroup})`
		})
		.returning({ id: accessGroup.id });
	if (!row) throw new Error('failed to create access group');
	return row.id;
}

/**
 * Locks the group for its editor's save and checks the version the page
 * loaded, compared to the millisecond as the editor renders it. `no key
 * update`, as the writes after it take: a document joining the group, or a
 * grant naming it, checks its foreign key with a key-share lock on the group,
 * which this leaves free.
 */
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

/** Moves the group's version: every write its editor makes does. */
export async function touchGroup(db: Db, id: string): Promise<void> {
	await db.update(accessGroup).set({ updatedAt: new Date() }).where(eq(accessGroup.id, id));
}

/** The agreement the group carries, or none. */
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
 * Adds and removes documents from the group's side, and answers which really
 * moved. Only the named documents change: membership set from a document's
 * own editor meanwhile is left as it is.
 *
 * The documents are locked first, in id order, as a document's own editor
 * locks its row before rewriting its groups, so the two queue on the document
 * rather than each holding what the other waits for; and their version moves,
 * so an editor open on one of them, which saves its whole group list, is
 * refused as stale instead of undoing this.
 *
 * A document deleted since the page loaded is no longer there to join, and is
 * left out of the insert and of the answer: the person's other changes stand,
 * and the editor's save names what is gone (`existingDocumentIds`).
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
		.for('update');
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

/** Which of these documents still exist. */
export async function existingDocumentIds(db: Db, ids: readonly string[]): Promise<string[]> {
	if (ids.length === 0) return [];
	const rows = await db
		.select({ id: document.id })
		.from(document)
		.where(inArray(document.id, [...ids]));
	return rows.map((row) => row.id);
}

/**
 * Writes `position = index` for each id, if `ids` is every group, each once,
 * and `expected` (the order the page loaded, when given) is the order as it
 * stands; otherwise writes nothing and says why: `stale` when somebody
 * reordered meanwhile, `mismatch` when a group was added or deleted, and
 * `unchanged` when it is the order that stands, so nothing is recorded for it.
 *
 * Every group row is locked first, in id order, which no write changes, so
 * two reorders queue on the same first row, and the order is read and
 * compared under those locks. The lock is `no key update`, as the position
 * writes are: a document joining a group, or a grant naming one, checks its
 * foreign key with a key-share lock on the group, which this then never holds
 * up, so neither can wait on this while holding what this waits for. (The
 * category reorders take the same lock for the same reason.)
 */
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
	for (const [position, id] of ids.entries()) {
		await db.update(accessGroup).set({ position }).where(eq(accessGroup.id, id));
	}
	return 'done';
}

/**
 * How many grants include the group. Any of them blocks its delete, whatever
 * state the grant is in (`access_grant_group` restricts).
 */
export async function groupGrantCount(db: Db, id: string): Promise<number> {
	const [row] = await db
		.select({ n: count() })
		.from(accessGrantGroup)
		.where(eq(accessGrantGroup.groupId, id));
	return row?.n ?? 0;
}

/**
 * `access_grant_group.group_id` is ON DELETE RESTRICT, so a group a live grant
 * names cannot be removed. The Postgres error code is translated here rather
 * than in the route: which constraint fires is a fact about the tables, and a
 * route that has to know `23503` knows something it has no way to verify.
 *
 * This was written as `cause.code === '23503'` in 3a and was wrong twice over,
 * so deleting a group a live grant named returned a 500 rather than the message
 * the route has been rendering for it all along. Drizzle wraps the driver error,
 * so the code is not where `cause.code` looks for it — hence `pgErrorCode`. And
 * Postgres reports an explicit ON DELETE RESTRICT as 23001, not 23503; 23503 is
 * what NO ACTION raises. Both are the same fact — a row still references this
 * one — so both are matched, and neither reading depends on remembering which
 * clause a future column is declared with.
 *
 * Answers whether this call deleted it, so a caller records the deletion only
 * then: of two at once, the second waits for the first and finds nothing.
 */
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

/** The groups a document belongs to, beside the setter that writes them. */
export async function documentGroupIds(db: Db, documentId: string): Promise<string[]> {
	const rows = await db
		.select({ groupId: documentGroup.groupId })
		.from(documentGroup)
		.where(eq(documentGroup.documentId, documentId));

	return rows.map((row) => row.groupId);
}

/**
 * Membership is replaced wholesale rather than diffed, so removing a document
 * from a group means posting a shorter list. One transaction, because a
 * half-applied replacement would leave a document in neither the old set nor
 * the new one.
 */
export async function setDocumentGroups(
	db: Db,
	documentId: string,
	groupIds: readonly string[]
): Promise<void> {
	await db.transaction(async (tx) => {
		await tx.delete(documentGroup).where(eq(documentGroup.documentId, documentId));

		const unique = [...new Set(groupIds)];
		if (unique.length === 0) return;

		await tx.insert(documentGroup).values(unique.map((groupId) => ({ documentId, groupId })));
	});
}
