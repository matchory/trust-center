import { and, asc, count, eq, inArray, sql } from 'drizzle-orm';
import { recordEvent } from '../audit';
import { lowerRole, type RoleGroups, type StaffRole } from '../auth/roles';
import { endStaffAccess } from '../auth/session';
import type { Db } from '../db';
import { scimGroup, scimGroupMember, scimUser, staffUser } from '../db/schema';
import { lockStaffGrants } from '../oauth/grants';
import {
	applyGroupPatch,
	GROUP_SCHEMA,
	ScimError,
	type GroupFields,
	type GroupFilter,
	type parseGroupBody
} from './protocol';
import { rolesFromGroups, scimDecides } from './roles';
import { governedStaff, type ScimActor, type ScimUserRow, type Tx } from './users';

type GroupRow = typeof scimGroup.$inferSelect;
export type ScimGroupRow = GroupRow & { members: string[] };

export function toGroupResource(row: ScimGroupRow, baseUrl: string, withMembers = true) {
	return {
		schemas: [GROUP_SCHEMA],
		id: row.id,
		displayName: row.displayName,
		...(row.externalId === null ? {} : { externalId: row.externalId }),
		...(withMembers && {
			members: row.members.map((value) => ({
				value,
				type: 'User',
				$ref: `${baseUrl}/auth/scim/Users/${value}`
			}))
		}),
		meta: {
			resourceType: 'Group',
			created: row.createdAt.toISOString(),
			lastModified: row.updatedAt.toISOString(),
			location: `${baseUrl}/auth/scim/Groups/${row.id}`
		}
	};
}

async function membersOf(db: Db | Tx, ids: string[]): Promise<Map<string, string[]>> {
	const members = new Map<string, string[]>(ids.map((id) => [id, []]));
	if (ids.length === 0) return members;
	const rows = await db
		.select()
		.from(scimGroupMember)
		.where(inArray(scimGroupMember.groupId, ids))
		.orderBy(asc(scimGroupMember.scimUserId));
	for (const row of rows) members.get(row.groupId)!.push(row.scimUserId);
	return members;
}

export async function getScimGroup(db: Db, id: string): Promise<ScimGroupRow> {
	const [row] = await db.select().from(scimGroup).where(eq(scimGroup.id, id));
	if (!row) throw new ScimError(404, undefined, 'no such group');
	return { ...row, members: (await membersOf(db, [id])).get(id)! };
}

export async function listScimGroups(
	db: Db,
	filter: GroupFilter | null,
	paging: { startIndex: number; count: number },
	withMembers: boolean
): Promise<{ total: number; rows: ScimGroupRow[] }> {
	const where =
		filter === null
			? undefined
			: filter.attribute === 'displayName'
				? sql`lower(${scimGroup.displayName}) = lower(${filter.value})`
				: eq(scimGroup.externalId, filter.value);
	const [totals, rows] = await Promise.all([
		db.select({ total: count() }).from(scimGroup).where(where),
		db
			.select()
			.from(scimGroup)
			.where(where)
			.orderBy(asc(scimGroup.createdAt), asc(scimGroup.id))
			.limit(paging.count)
			.offset(paging.startIndex - 1)
	]);
	const members = withMembers
		? await membersOf(
				db,
				rows.map((row) => row.id)
			)
		: new Map<string, string[]>();
	return {
		total: totals[0]?.total ?? 0,
		rows: rows.map((row) => ({ ...row, members: members.get(row.id) ?? [] }))
	};
}

async function setRole(
	tx: Tx,
	staffId: string,
	from: StaffRole,
	to: StaffRole,
	actor: ScimActor
): Promise<void> {
	if (from === to) return;

	await tx.update(staffUser).set({ role: to }).where(eq(staffUser.id, staffId));
	await recordEvent(tx, {
		action: 'staff.role_changed',
		actor: { type: 'scim', id: actor.secretId },
		subjectType: 'staff',
		subjectId: staffId,
		meta: { from, to }
	});
}

async function endAccess(tx: Tx, staffId: string, actor: ScimActor): Promise<void> {
	const role = await endStaffAccess(tx as unknown as Db, {
		staffId,
		reason: 'no_role',
		byScimSecretId: actor.secretId
	});
	await recordEvent(tx, {
		action: 'staff.role_removed',
		actor: { type: 'scim', id: actor.secretId },
		subjectType: 'staff',
		subjectId: staffId,
		meta: { from: role }
	});
}

type Change = Omit<GroupFields, 'members'> & { members: ReadonlySet<string> };

/** `next` returns null to delete the group. */
async function change(
	db: Db,
	id: string | null,
	actor: ScimActor,
	groups: RoleGroups,
	next: (current: GroupFields | null) => Change | null
): Promise<ScimGroupRow | null> {
	return db.transaction(async (tx) => {
		// One group change at a time: whether SCIM decides depends on every group at once.
		await tx.execute(sql`LOCK TABLE ${scimGroup} IN SHARE ROW EXCLUSIVE MODE`);

		let current: ScimGroupRow | null = null;
		if (id !== null) {
			const [row] = await tx.select().from(scimGroup).where(eq(scimGroup.id, id));
			if (!row) throw new ScimError(404, undefined, 'no such group');
			current = { ...row, members: (await membersOf(tx, [id])).get(id)! };
		}
		const wanted = next(current && { ...current, members: new Set(current.members) });

		const before = await rolesFromGroups(tx, groups);
		const decided = await scimDecides(tx, groups);
		const had = new Set(current?.members);
		const kept =
			current?.displayName === wanted?.displayName && current?.externalId === wanted?.externalId;
		const touched = [...new Set([...had, ...(wanted?.members ?? [])])].filter(
			(member) => !kept || had.has(member) !== wanted?.members.has(member)
		);
		// Everyone while SCIM does not decide, as this change may be the one that completes it.
		const involved = new Set([...touched, ...(decided ? [] : before.keys())]);
		// In id order, and before any staff row, as a sign-in locks them.
		const people =
			involved.size === 0
				? []
				: await tx
						.select({
							id: scimUser.id,
							userName: scimUser.userName,
							staffUserId: scimUser.staffUserId
						})
						.from(scimUser)
						.where(inArray(scimUser.id, [...involved]))
						.orderBy(asc(scimUser.id))
						.for('update');

		const known = new Set(people.map((person) => person.id));
		const unknown = [...(wanted?.members ?? [])].find(
			(member) => !had.has(member) && !known.has(member)
		);
		if (unknown) throw new ScimError(400, 'invalidValue', `no such user: ${unknown}`);

		const row = await write(tx, current, wanted);

		const after = await rolesFromGroups(tx, groups);
		const decides = await scimDecides(tx, groups);
		await applyRoles(tx, people, { before, after, decided, decides }, actor);
		return row;
	});
}

async function applyRoles(
	tx: Tx,
	people: Pick<ScimUserRow, 'id' | 'userName' | 'staffUserId'>[],
	roles: {
		before: Map<string, StaffRole>;
		after: Map<string, StaffRole>;
		decided: boolean;
		decides: boolean;
	},
	actor: ScimActor
): Promise<void> {
	const { before, after, decided, decides } = roles;

	const moved = people.filter((person) => before.get(person.id) !== after.get(person.id));
	if (moved.length > 0) {
		// A sign-in whose claims are older than this starts over. Not `now()`: that is when this
		// transaction began, before it waited for its locks.
		await tx
			.update(scimUser)
			.set({ updatedAt: sql`clock_timestamp()` })
			.where(
				inArray(
					scimUser.id,
					moved.map((person) => person.id)
				)
			);
	}

	const governed = new Map<string, { old?: StaffRole; has?: StaffRole }>();
	for (const person of decides && !decided ? people : moved) {
		const old = before.get(person.id);
		const has = after.get(person.id);
		if (!old && !has) continue;
		for (const staff of await governedStaff(tx, person)) governed.set(staff.id, { old, has });
	}
	if (governed.size === 0) return;

	// Every staff row, then every grant, each in id order: an admin ending a colleague's connection
	// holds their own row, and one removing a client holds several people's grants.
	const locked = await tx
		.select({ id: staffUser.id, role: staffUser.role })
		.from(staffUser)
		.where(inArray(staffUser.id, [...governed.keys()]))
		.orderBy(asc(staffUser.id))
		.for('update');
	const affected = locked
		.map((staff) => ({ id: staff.id, role: staff.role as StaffRole, ...governed.get(staff.id)! }))
		// While SCIM does not decide, a change may only take away what these groups gave.
		.filter(({ role, old }) => decides || (old && lowerRole(old, role) === role));
	await lockStaffGrants(
		tx,
		affected.filter((staff) => !staff.has).map((staff) => staff.id)
	);

	for (const { id, role, old, has } of affected) {
		if (!has) {
			await endAccess(tx, id, actor);
			continue;
		}
		// Only a promotion raises: a sign-in may have lowered someone since SCIM last heard of them.
		const promoted = decides && has !== old && (!old || lowerRole(old, has) === old);
		await setRole(tx, id, role, promoted ? has : lowerRole(has, role), actor);
	}
}

async function write(
	tx: Tx,
	current: ScimGroupRow | null,
	wanted: Change | null
): Promise<ScimGroupRow | null> {
	if (wanted === null) {
		if (current) await tx.delete(scimGroup).where(eq(scimGroup.id, current.id));
		return null;
	}

	const fields = { displayName: wanted.displayName, externalId: wanted.externalId };
	const [row] = current
		? await tx
				.update(scimGroup)
				.set({ ...fields, updatedAt: new Date() })
				.where(eq(scimGroup.id, current.id))
				.returning()
		: await tx.insert(scimGroup).values(fields).returning();
	const groupId = row!.id;

	const had = new Set(current?.members);
	const gone = [...had].filter((member) => !wanted.members.has(member));
	const added = [...wanted.members].filter((member) => !had.has(member));
	if (gone.length > 0) {
		await tx
			.delete(scimGroupMember)
			.where(and(eq(scimGroupMember.groupId, groupId), inArray(scimGroupMember.scimUserId, gone)));
	}
	if (added.length > 0) {
		await tx.insert(scimGroupMember).values(added.map((scimUserId) => ({ groupId, scimUserId })));
	}
	return { ...row!, members: [...wanted.members].sort() };
}

type GroupBody = ReturnType<typeof parseGroupBody>;

export async function createScimGroup(
	db: Db,
	body: GroupBody,
	actor: ScimActor,
	groups: RoleGroups
): Promise<ScimGroupRow> {
	const row = await change(db, null, actor, groups, () => ({
		...body,
		members: body.members ?? new Set()
	}));
	return row!;
}

export async function replaceScimGroup(
	db: Db,
	id: string,
	body: GroupBody,
	actor: ScimActor,
	groups: RoleGroups
): Promise<ScimGroupRow> {
	const row = await change(db, id, actor, groups, (current) => ({
		...body,
		members: body.members ?? current!.members
	}));
	return row!;
}

export async function patchScimGroup(
	db: Db,
	id: string,
	body: unknown,
	actor: ScimActor,
	groups: RoleGroups
): Promise<void> {
	await change(db, id, actor, groups, (current) => applyGroupPatch(current!, body));
}

export async function deleteScimGroup(
	db: Db,
	id: string,
	actor: ScimActor,
	groups: RoleGroups
): Promise<void> {
	await change(db, id, actor, groups, () => null);
}
