import { and, asc, count, eq, isNull, ne, or, sql } from 'drizzle-orm';
import { scimUser, staffSession, staffUser } from '../db/schema';
import { recordEvent } from '../audit';
import { endChatAccess } from '../auth/chat-access';
import { lockStaffGrants, revokeStaffGrants } from '../oauth/grants';
import { applyPatch, ScimError, USER_SCHEMA } from './protocol';
import type { UserFields, UserFilter } from './protocol';
import type { Db } from '../db';
import { lowerRole, type RoleGroups, type StaffRole } from '../auth/roles';
import { scimRole } from './roles';

// SCIM is the only writer of `disabled_at`, so a reactivation may clear it unasked.

export type ScimUserRow = typeof scimUser.$inferSelect;
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export interface ScimActor {
	secretId: string;
}

export function toResource(row: ScimUserRow, baseUrl: string) {
	return {
		schemas: [USER_SCHEMA],
		id: row.id,
		userName: row.userName,
		...(row.externalId === null ? {} : { externalId: row.externalId }),
		...(row.displayName === null ? {} : { displayName: row.displayName }),
		active: row.active,
		meta: {
			resourceType: 'User',
			created: row.createdAt.toISOString(),
			lastModified: row.updatedAt.toISOString(),
			location: `${baseUrl}/auth/scim/Users/${row.id}`
		}
	};
}

/** Drizzle wraps the driver's error; the SQLSTATE is on the cause. */
function isUniqueViolation(error: unknown): boolean {
	return (error as { cause?: { code?: string } }).cause?.code === '23505';
}

function conflict(): ScimError {
	return new ScimError(409, 'uniqueness', 'userName is already in use');
}

type Governing = Pick<ScimUserRow, 'id' | 'userName' | 'staffUserId'>;

// Also by sign-in name: somebody who signed in before their SCIM record existed was never linked.
const governedBy = (row: Governing) =>
	sql`(${staffUser.id} = ${row.staffUserId}
		OR (lower(${staffUser.idpUsername}) = lower(${row.userName})
			AND NOT EXISTS (
				SELECT 1 FROM ${scimUser} other
				WHERE other.staff_user_id = ${staffUser.id} AND other.id <> ${row.id}
			)))`;

export async function governedStaff(tx: Tx, row: Governing): Promise<{ id: string }[]> {
	return tx.select({ id: staffUser.id }).from(staffUser).where(governedBy(row));
}

// Nobody a record governs by name alone may drop out of its reach, or into that of the next record
// with the old name.
async function carryName(tx: Tx, from: Governing, to: Governing): Promise<void> {
	await tx
		.select({ id: staffUser.id })
		.from(staffUser)
		.where(or(governedBy(from), governedBy(to)))
		.orderBy(asc(staffUser.id))
		.for('update');
	await tx
		.update(staffUser)
		.set({ idpUsername: to.userName })
		.where(and(governedBy(from), sql`lower(${staffUser.idpUsername}) = lower(${from.userName})`));
}

async function enforce(
	tx: Tx,
	row: ScimUserRow,
	actor: ScimActor,
	wasActive: boolean
): Promise<void> {
	const disabling = !row.active;
	const reason = disabling ? 'scim_deactivated' : 'scim_reactivated';
	// Locked before the grants are read, as a consent's approval locks it: a concurrent one commits
	// first, or finds the row disabled.
	const governed = await tx
		.select({ id: staffUser.id, disabledAt: staffUser.disabledAt })
		.from(staffUser)
		.where(governedBy(row))
		.orderBy(asc(staffUser.id))
		.for('update');
	if (disabling) {
		await lockStaffGrants(
			tx,
			governed.map((staff) => staff.id)
		);
	}

	if (disabling && wasActive && governed.length === 0) {
		await recordEvent(tx, {
			action: 'scim_user.deactivation_unmatched',
			actor: { type: 'scim', id: actor.secretId },
			subjectType: 'scim_user',
			subjectId: row.id,
			meta: { userName: row.userName }
		});
	}

	for (const staff of governed) {
		if (disabling) {
			// Even for a row already disabled: a session minted in a race must not outlive this call.
			await tx
				.update(staffSession)
				.set({ revokedAt: new Date() })
				.where(and(eq(staffSession.staffUserId, staff.id), isNull(staffSession.revokedAt)));
			// Ended, not only refused: a reactivation must not bring the person's agents back.
			await revokeStaffGrants(tx as unknown as Db, {
				staffId: staff.id,
				reason,
				byScimSecretId: actor.secretId
			});
			await endChatAccess(tx as unknown as Db, {
				staffId: staff.id,
				byScimSecretId: actor.secretId
			});

			if (staff.disabledAt !== null) continue;
		} else {
			if (staff.disabledAt === null) continue;

			// A session minted in a race with the deactivation would become valid again.
			await tx
				.update(staffSession)
				.set({ revokedAt: new Date() })
				.where(and(eq(staffSession.staffUserId, staff.id), isNull(staffSession.revokedAt)));
		}

		await tx
			.update(staffUser)
			.set({ disabledAt: disabling ? new Date() : null })
			.where(eq(staffUser.id, staff.id));

		await recordEvent(tx, {
			action: disabling ? 'staff.disabled' : 'staff.enabled',
			actor: { type: 'scim', id: actor.secretId },
			subjectType: 'staff',
			subjectId: staff.id,
			meta: { reason }
		});
	}
}

export async function createScimUser(
	db: Db,
	fields: UserFields,
	actor: ScimActor
): Promise<ScimUserRow> {
	try {
		return await db.transaction(async (tx) => {
			const [row] = await tx.insert(scimUser).values(fields).returning();
			if (!row) throw new Error('failed to create scim user');

			await enforce(tx, row, actor, true);
			return row;
		});
	} catch (error) {
		if (isUniqueViolation(error)) throw conflict();
		throw error;
	}
}

export async function getScimUser(db: Db, id: string): Promise<ScimUserRow | undefined> {
	const [row] = await db.select().from(scimUser).where(eq(scimUser.id, id));
	return row;
}

export async function listScimUsers(
	db: Db,
	filter: UserFilter | null,
	paging: { startIndex: number; count: number }
): Promise<{ total: number; rows: ScimUserRow[] }> {
	const where =
		filter === null
			? undefined
			: filter.attribute === 'userName'
				? sql`lower(${scimUser.userName}) = lower(${filter.value})`
				: eq(scimUser.externalId, filter.value);

	const [totals, rows] = await Promise.all([
		db.select({ total: count() }).from(scimUser).where(where),
		db
			.select()
			.from(scimUser)
			.where(where)
			.orderBy(asc(scimUser.createdAt), asc(scimUser.id))
			.limit(paging.count)
			.offset(paging.startIndex - 1)
	]);

	return { total: totals[0]?.total ?? 0, rows };
}

async function update(
	db: Db,
	id: string,
	actor: ScimActor,
	next: (current: UserFields) => UserFields
): Promise<ScimUserRow> {
	try {
		return await db.transaction(async (tx) => {
			const [current] = await tx.select().from(scimUser).where(eq(scimUser.id, id)).for('update');
			if (!current) throw new ScimError(404, undefined, 'no such user');

			const [row] = await tx
				.update(scimUser)
				.set({ ...next(current), updatedAt: new Date() })
				.where(eq(scimUser.id, id))
				.returning();

			if (row!.userName !== current.userName) await carryName(tx, current, row!);
			await enforce(tx, row!, actor, current.active);
			return row!;
		});
	} catch (error) {
		if (isUniqueViolation(error)) throw conflict();
		throw error;
	}
}

export function replaceScimUser(
	db: Db,
	id: string,
	fields: UserFields,
	actor: ScimActor
): Promise<ScimUserRow> {
	return update(db, id, actor, () => fields);
}

export function patchScimUser(
	db: Db,
	id: string,
	body: unknown,
	actor: ScimActor
): Promise<ScimUserRow> {
	return update(db, id, actor, (current) => applyPatch(current, body));
}

export type LoginVerdict = 'allowed' | 'scim_inactive' | 'missing_username' | 'outdated';

export interface LoginRoles {
	claimed: StaffRole;
	/** Null with SCIM off. `claimsSince` is the database's time before the claims were fetched. */
	scim: { groups: RoleGroups; claimsSince: string } | null;
}

// Once any SCIM record exists, a login without a sign-in name is refused: no deactivation could
// reach it.
export async function reconcileLogin(
	db: Db,
	staffUserId: string,
	username: string | null,
	roles: LoginRoles
): Promise<{ verdict: LoginVerdict; role: StaffRole }> {
	return db.transaction(async (tx) => {
		// Records before the staff row, in id order, as a SCIM update locks them; the other order
		// deadlocks.
		const records = await tx
			.select({
				id: scimUser.id,
				active: scimUser.active,
				staffUserId: scimUser.staffUserId,
				named: sql<boolean>`coalesce(lower(${scimUser.userName}) = lower(${username}), false)`,
				newerThanClaims: sql<boolean>`${scimUser.updatedAt} >= ${roles.scim?.claimsSince ?? 'infinity'}::timestamptz`
			})
			.from(scimUser)
			.where(
				sql`lower(${scimUser.userName}) = lower(${username})
					OR ${scimUser.staffUserId} = ${staffUserId}`
			)
			.orderBy(asc(scimUser.id))
			.for('update');

		const named = records.find((record) => record.named);
		const record = named ?? records[0];
		// Read under the record's lock, so a group change is either seen here or applied after.
		const fromGroups =
			record && roles.scim ? await scimRole(tx, record.id, roles.scim.groups) : null;
		// Without a SCIM role to cap it, an older claim would give back what a change just took away.
		if (record?.active && record.newerThanClaims && !fromGroups) {
			return { verdict: 'outdated', role: roles.claimed };
		}
		// The lower, as either may be stale: an IdP can take most of an hour to send a change.
		const role = fromGroups ? lowerRole(fromGroups, roles.claimed) : roles.claimed;

		await tx
			.update(staffUser)
			.set({ idpUsername: username, role })
			.where(eq(staffUser.id, staffUserId));

		if (username === null) {
			const [any] = await tx.select({ id: scimUser.id }).from(scimUser).limit(1);
			if (any) return { verdict: 'missing_username', role };
		}

		if (named && named.staffUserId !== staffUserId) {
			// One renamed on both sides since its last login is still linked to its old record.
			await tx
				.update(scimUser)
				.set({ staffUserId: null })
				.where(and(eq(scimUser.staffUserId, staffUserId), ne(scimUser.id, named.id)));
			await tx.update(scimUser).set({ staffUserId }).where(eq(scimUser.id, named.id));
		}

		if (named && !named.active) return { verdict: 'scim_inactive', role };
		return { verdict: 'allowed', role };
	});
}
