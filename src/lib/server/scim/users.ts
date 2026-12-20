import { and, asc, count, eq, isNull, ne, sql } from 'drizzle-orm';
import { scimUser, staffSession, staffUser } from '../db/schema';
import { recordEvent } from '../audit';
import { revokeStaffGrants } from '../oauth/grants';
import { applyPatch, ScimError, USER_SCHEMA } from './protocol';
import type { UserFields, UserFilter } from './protocol';
import type { Db } from '../db';

/*
 * SCIM's one job here is the leaver (issue #5): a staff session is checked
 * against `staff_user.disabled_at` on every request, so setting that column is
 * what makes IdP offboarding take effect on the next click rather than when the
 * session expires. Role and profile stay with just-in-time login, which is the
 * only writer of either — two writers with different ideas of a role is the
 * failure the issue asks to design out.
 *
 * SCIM is in turn the only writer of `disabled_at`, which is what lets a
 * reactivation clear it without asking who set it.
 */

export type ScimUserRow = typeof scimUser.$inferSelect;
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** Who caused a SCIM change: always the secret the IdP presented. */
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

/**
 * The staff rows a SCIM record governs: the one linked to it, and every row
 * whose last login carried its `userName` that no *other* record has claimed.
 *
 * The second half is what reaches a person who signed in before their SCIM
 * record existed — an initial sync, or SCIM set up on a running deployment —
 * and so was never linked. Without it, deactivating them would change nothing
 * until a login that, for a leaver, never comes.
 */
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

/**
 * Brings the governed staff rows into line with the record. Idempotent: an
 * IdP re-sends state on every sync cycle, and only a row that actually changes
 * gets an audit event — the log is append-only, so an event for a change that
 * did not happen could never be taken back.
 *
 * A reactivation re-enables every governed row, a username match included. A
 * row reached that way that belongs to a previous holder of a reused sign-in
 * name gets no session from it: its sessions were revoked when it was disabled,
 * and a new one needs that person to authenticate at the IdP.
 */
async function enforce(
	tx: Tx,
	row: ScimUserRow,
	actor: ScimActor,
	reason: 'scim_deactivated' | 'scim_reactivated'
): Promise<void> {
	const disabling = reason === 'scim_deactivated';

	for (const staff of await governedStaff(tx, row)) {
		if (disabling) {
			// The row first, as a consent's approval locks it: an approval already
			// holding it commits its grant before this reads the live grants below,
			// and one that comes after waits, then finds the row disabled.
			await tx
				.select({ id: staffUser.id })
				.from(staffUser)
				.where(eq(staffUser.id, staff.id))
				.for('update');
			// Unconditionally, even for a row already disabled: a session minted in
			// a race with an earlier deactivation must not outlive this one.
			await tx
				.update(staffSession)
				.set({ revokedAt: new Date() })
				.where(and(eq(staffSession.staffUserId, staff.id), isNull(staffSession.revokedAt)));
			// Ended, not only refused while `disabled_at` is set: a reactivation
			// lets the person back in, and must not bring their agents back with
			// them. In this transaction, so a deactivation that rolls back ends none.
			await revokeStaffGrants(tx as unknown as Db, {
				staffId: staff.id,
				reason,
				byScimSecretId: actor.secretId
			});

			if (staff.disabledAt !== null) continue;
		} else {
			if (staff.disabledAt === null) continue;

			// Every session alive at this moment was minted after the deactivation
			// revoked the rest — a sign-in that passed `reconcileLogin` just before
			// the deactivation committed. Refused while the row was disabled, it
			// would validate again from here on, so it goes now. Only on a real
			// change: an IdP re-sends `active: true` every cycle.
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

/**
 * PUT and PATCH both end here: the new field values are written and enforced
 * in one transaction, under a row lock, so two concurrent sync calls for one
 * user cannot interleave a deactivation with a stale reactivation.
 */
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

/**
 * Called from the OIDC callback after the staff row is upserted. Records the
 * sign-in name, links the row to the SCIM record that names it, and says
 * whether that record lets the login proceed.
 *
 * A login with no SCIM record is allowed: SCIM is optional, and a deployment
 * without it must sign in exactly as before. But once any SCIM record exists,
 * a login whose IdP releases no sign-in name is refused, because it is a login
 * no deactivation could ever reach.
 */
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

		// Every record this may change, locked before the staff row and in id
		// order: a SCIM update locks its record and then, in `enforce`, the
		// person, so a sign-in holding the person while it waits for a record
		// deadlocks with it. That includes the old record let go of below.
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
			// A staff row belongs to one record. One renamed on both sides since its
			// last login is still linked to its old record, which lets go of it here.
			await tx
				.update(scimUser)
				.set({ staffUserId: null })
				.where(and(eq(scimUser.staffUserId, staffUserId), ne(scimUser.id, row.id)));
			await tx.update(scimUser).set({ staffUserId }).where(eq(scimUser.id, row.id));
		}

		return row.active ? 'allowed' : 'scim_inactive';
	});
}
