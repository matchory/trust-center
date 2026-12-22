import { and, asc, count, eq, isNull, ne, sql } from 'drizzle-orm';
import { scimUser, staffSession, staffUser } from '../db/schema';
import { recordEvent } from '../audit';
import { revokeStaffGrants } from '../oauth/grants';
import { applyPatch, ScimError, USER_SCHEMA } from './protocol';
import type { UserFields, UserFilter } from './protocol';
import type { Db } from '../db';

// SCIM is the only writer of `disabled_at`, so a reactivation may clear it unasked.

export type ScimUserRow = typeof scimUser.$inferSelect;
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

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

// Also by sign-in name: somebody who signed in before their SCIM record existed was never linked.
async function governedStaff(
	tx: Tx,
	row: ScimUserRow
): Promise<{ id: string; disabledAt: Date | null }[]> {
	return tx
		.select({ id: staffUser.id, disabledAt: staffUser.disabledAt })
		.from(staffUser)
		.where(
			sql`${staffUser.id} = ${row.staffUserId}
				OR (lower(${staffUser.idpUsername}) = lower(${row.userName})
					AND NOT EXISTS (
						SELECT 1 FROM ${scimUser} other
						WHERE other.staff_user_id = ${staffUser.id} AND other.id <> ${row.id}
					))`
		);
}

async function enforce(
	tx: Tx,
	row: ScimUserRow,
	actor: ScimActor,
	reason: 'scim_deactivated' | 'scim_reactivated'
): Promise<void> {
	const disabling = reason === 'scim_deactivated';

	for (const staff of await governedStaff(tx, row)) {
		if (disabling) {
			// The row first, as a consent's approval locks it: a concurrent one commits before the grants
			// are read below, or finds the row disabled.
			await tx
				.select({ id: staffUser.id })
				.from(staffUser)
				.where(eq(staffUser.id, staff.id))
				.for('update');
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

			await enforce(tx, row, actor, row.active ? 'scim_reactivated' : 'scim_deactivated');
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

			await enforce(tx, row!, actor, row!.active ? 'scim_reactivated' : 'scim_deactivated');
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

export type LoginVerdict = 'allowed' | 'scim_inactive' | 'missing_username';

// Once any SCIM record exists, a login without a sign-in name is refused: no deactivation could
// reach it.
export async function reconcileLogin(
	db: Db,
	staffUserId: string,
	username: string | null
): Promise<LoginVerdict> {
	return db.transaction(async (tx) => {
		if (username === null) {
			await tx.update(staffUser).set({ idpUsername: null }).where(eq(staffUser.id, staffUserId));
			const [any] = await tx.select({ id: scimUser.id }).from(scimUser).limit(1);
			return any === undefined ? 'allowed' : 'missing_username';
		}

		// Records before the staff row, in id order, as a SCIM update locks them; the other order
		// deadlocks.
		const records = await tx
			.select({
				id: scimUser.id,
				active: scimUser.active,
				staffUserId: scimUser.staffUserId,
				named: sql<boolean>`lower(${scimUser.userName}) = lower(${username})`
			})
			.from(scimUser)
			.where(
				sql`lower(${scimUser.userName}) = lower(${username})
					OR ${scimUser.staffUserId} = ${staffUserId}`
			)
			.orderBy(asc(scimUser.id))
			.for('update');

		await tx.update(staffUser).set({ idpUsername: username }).where(eq(staffUser.id, staffUserId));

		const row = records.find((record) => record.named);
		if (!row) return 'allowed';

		if (row.staffUserId !== staffUserId) {
			// One renamed on both sides since its last login is still linked to its old record.
			await tx
				.update(scimUser)
				.set({ staffUserId: null })
				.where(and(eq(scimUser.staffUserId, staffUserId), ne(scimUser.id, row.id)));
			await tx.update(scimUser).set({ staffUserId }).where(eq(scimUser.id, row.id));
		}

		return row.active ? 'allowed' : 'scim_inactive';
	});
}
