import { and, asc, count, eq, gt, inArray, isNull, notInArray, sql } from 'drizzle-orm';
import { nameOf } from '../../admin/names';
import { translationAction } from '../admin/actions';
import { groupByKey } from '../collections';
import { getConfig } from '../config';
import { recordEvent, type StaffAct } from '../audit';
import { lastPosition, writeOrder } from '../content/positions';
import {
	accessGrant,
	accessGrantGroup,
	accessGroup,
	accessGroupTranslation,
	document,
	documentGroup
} from '../db/schema';
import { auditName, sameText } from '../ops/content/shared';
import { deleteTranslation } from '../ops/content/translation-removal';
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

export interface GroupText {
	name: string;
	description: string | null;
}

export async function createGroup(
	db: Db,
	input: {
		slug: string;
		position?: number;
		ndaTemplateId?: string | null;
		texts?: ReadonlyMap<string, GroupText>;
	},
	by: StaffAct
): Promise<string> {
	const { texts = new Map<string, GroupText>(), ...values } = input;
	return db.transaction(async (tx) => {
		const [row] = await tx
			.insert(accessGroup)
			.values({
				...values,
				position: values.position ?? lastPosition(accessGroup.position)
			})
			.returning({ id: accessGroup.id, position: accessGroup.position });
		if (!row) throw new Error('failed to create access group');
		for (const [locale, text] of texts) await setGroupTranslation(tx, row.id, locale, text);

		await recordEvent(tx, {
			action: 'access_group.created',
			actor: { type: 'staff', id: by.staffId },
			subjectType: 'access_group',
			subjectId: row.id,
			ip: by.ip,
			ua: by.ua,
			meta: { name: auditName(namesOf(texts)), slug: values.slug, position: row.position }
		});
		return row.id;
	});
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

const namesOf = (texts: ReadonlyMap<string, GroupText>) =>
	Object.fromEntries([...texts].map(([locale, text]) => [locale, text.name]));

export async function saveGroup(
	db: Db,
	id: string,
	input: {
		expectedUpdatedAt: string;
		/** Left out where the form did not change it. */
		ndaTemplateId?: string | null;
		texts: ReadonlyMap<string, GroupText>;
		members: { add: readonly string[]; remove: readonly string[] };
	},
	by: StaffAct
): Promise<'ok' | 'missing' | 'stale'> {
	return db.transaction(async (tx) => {
		const version = await lockGroupVersion(tx, id, input.expectedUpdatedAt);
		if (version !== 'ok') return version;
		const group = (await getGroup(tx, id))!;
		const name = auditName({ ...group.names, ...namesOf(input.texts) });
		const audited = {
			actor: { type: 'staff', id: by.staffId },
			subjectType: 'access_group',
			subjectId: id,
			ip: by.ip,
			ua: by.ua
		} as const;

		if (input.ndaTemplateId !== undefined && input.ndaTemplateId !== group.ndaTemplateId) {
			await setGroupAgreement(tx, id, input.ndaTemplateId);
			await recordEvent(tx, {
				action: 'access_group.updated',
				...audited,
				meta: {
					name,
					slug: group.slug,
					position: group.position,
					ndaTemplateId: input.ndaTemplateId
				}
			});
		}

		const texts = [...input.texts].filter(
			([locale, text]) =>
				!sameText(group.names[locale], text.name) ||
				!sameText(group.descriptions[locale], text.description)
		);
		if (texts.length > 0) {
			for (const [locale, text] of texts) await setGroupTranslation(tx, id, locale, text);
			await touchGroup(tx, id);
			await recordEvent(tx, {
				action: translationAction('access_group'),
				...audited,
				meta: { name, locales: texts.map(([locale]) => locale) }
			});
		}

		const { added, removed } = await changeGroupMembers(
			tx,
			id,
			input.members.add,
			input.members.remove
		);
		if (added.length + removed.length > 0) {
			await touchGroup(tx, id);
			await recordEvent(tx, {
				action: 'access_group.members.updated',
				...audited,
				meta: { name, slug: group.slug, added, removed }
			});
		}
		return 'ok';
	});
}

export async function removeGroupTranslation(
	db: Db,
	id: string,
	input: { expectedUpdatedAt: string; locale: string },
	by: StaffAct
): Promise<'ok' | 'missing' | 'stale'> {
	return db.transaction(async (tx) => {
		const version = await lockGroupVersion(tx, id, input.expectedUpdatedAt);
		if (version !== 'ok') return version;
		const group = (await getGroup(tx, id))!;
		if (!(await deleteTranslation(tx, accessGroupTranslation.groupId, id, input.locale))) {
			return 'missing';
		}
		await touchGroup(tx, id);
		await recordEvent(tx, {
			action: 'access_group.translation_removed',
			actor: { type: 'staff', id: by.staffId },
			subjectType: 'access_group',
			subjectId: id,
			ip: by.ip,
			ua: by.ua,
			meta: { name: auditName(group.names), locales: [input.locale] }
		});
		return 'ok';
	});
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
	expected: readonly string[] | undefined,
	by: StaffAct
): Promise<'done' | 'unchanged' | 'stale' | 'mismatch'> {
	return db.transaction(async (tx) => {
		await tx
			.select({ id: accessGroup.id })
			.from(accessGroup)
			.orderBy(asc(accessGroup.id))
			.for('no key update');
		const order = (
			await tx
				.select({ id: accessGroup.id })
				.from(accessGroup)
				.orderBy(asc(accessGroup.position), asc(accessGroup.slug))
		).map((row) => row.id);
		if (
			expected &&
			(expected.length !== order.length || expected.some((id, i) => order[i] !== id))
		) {
			return 'stale';
		}
		const every = new Set(order);
		if (ids.length !== every.size || new Set(ids).size !== ids.length) return 'mismatch';
		if (!ids.every((id) => every.has(id))) return 'mismatch';
		if (ids.every((id, i) => order[i] === id)) return 'unchanged';
		await writeOrder(tx, accessGroup, ids);
		await recordEvent(tx, {
			action: 'access_group.reordered',
			actor: { type: 'staff', id: by.staffId },
			subjectType: 'access_group',
			ip: by.ip,
			ua: by.ua,
			meta: { ids }
		});
		return 'done';
	});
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
export async function deleteGroup(db: Db, id: string, by: StaffAct): Promise<boolean> {
	try {
		return await db.transaction(async (tx) => {
			const row = tx.select({ id: accessGroup.id }).from(accessGroup).where(eq(accessGroup.id, id));
			const [locked] = await row.for('no key update');
			if (!locked) return false;
			const members = tx
				.select({ id: documentGroup.documentId })
				.from(documentGroup)
				.where(eq(documentGroup.groupId, id));
			await tx
				.select({ id: document.id })
				.from(document)
				.where(inArray(document.id, members))
				.orderBy(asc(document.id))
				.for('no key update');
			// Waits for a document that is just joining, so that the read below sees it.
			await row.for('update');
			const group = await getGroup(tx, id);
			if (!group) return false;

			await tx.update(document).set({ updatedAt: new Date() }).where(inArray(document.id, members));
			await tx.delete(accessGroup).where(eq(accessGroup.id, id));

			await recordEvent(tx, {
				action: 'access_group.deleted',
				actor: { type: 'staff', id: by.staffId },
				subjectType: 'access_group',
				subjectId: id,
				ip: by.ip,
				ua: by.ua,
				meta: {
					name: auditName(group.names),
					slug: group.slug,
					documentCount: group.documentCount
				}
			});
			return true;
		});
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
