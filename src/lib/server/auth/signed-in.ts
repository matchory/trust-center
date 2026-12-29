import { and, asc, eq, exists, gt, inArray, isNull, or, sql } from 'drizzle-orm';
import { recordEvent, type Origin } from '../audit';
import type { Db } from '../db';
import { chatAccount, chatLinkCode, oauthGrant, staffSession, staffUser } from '../db/schema';
import type { StaffRole } from './roles';
import { endStaffAccess } from './session';

export interface SignedInPerson {
	id: string;
	name: string;
	email: string;
	role: StaffRole;
	lastLoginAt: Date | null;
	hasSession: boolean;
	agents: number;
	chatAccounts: number;
}

/** Everyone with a session, a connected agent or chat account, or a code to connect one: whoever has none has nothing to end. */
export async function listSignedIn(db: Db, staffId?: string): Promise<SignedInPerson[]> {
	const session = exists(
		db
			.select({ one: sql`1` })
			.from(staffSession)
			.where(
				and(
					eq(staffSession.staffUserId, staffUser.id),
					isNull(staffSession.revokedAt),
					gt(staffSession.expiresAt, sql`now()`)
				)
			)
	);
	const grants = and(eq(oauthGrant.staffUserId, staffUser.id), isNull(oauthGrant.revokedAt));
	const rows = await db
		.select({
			id: staffUser.id,
			name: staffUser.name,
			email: staffUser.email,
			role: staffUser.role,
			lastLoginAt: staffUser.lastLoginAt,
			hasSession: sql<boolean>`${session}`,
			agents: db.$count(oauthGrant, grants),
			chatAccounts: db.$count(chatAccount, eq(chatAccount.staffUserId, staffUser.id))
		})
		.from(staffUser)
		.where(
			and(
				staffId === undefined ? undefined : eq(staffUser.id, staffId),
				isNull(staffUser.disabledAt),
				or(
					session,
					exists(
						db
							.select({ one: sql`1` })
							.from(oauthGrant)
							.where(grants)
					),
					exists(
						db
							.select({ one: sql`1` })
							.from(chatAccount)
							.where(eq(chatAccount.staffUserId, staffUser.id))
					),
					exists(
						db
							.select({ one: sql`1` })
							.from(chatLinkCode)
							.where(
								and(
									eq(chatLinkCode.staffUserId, staffUser.id),
									gt(chatLinkCode.expiresAt, sql`now()`)
								)
							)
					)
				)
			)
		)
		.orderBy(asc(staffUser.name), asc(staffUser.id));
	return rows.map((row) => ({ ...row, role: row.role as StaffRole }));
}

/** False when there was nothing to end, so that a second press records nothing. */
export async function endColleagueAccess(
	db: Db,
	input: { staffId: string; byStaffId: string; origin: Origin }
): Promise<boolean> {
	return db.transaction(async (transaction) => {
		const tx = transaction as unknown as Db;
		// Both in id order, as two admins may end each other's access at once.
		await tx
			.select({ id: staffUser.id })
			.from(staffUser)
			.where(inArray(staffUser.id, [input.staffId, input.byStaffId]))
			.orderBy(staffUser.id)
			.for('update');
		if ((await listSignedIn(tx, input.staffId)).length === 0) return false;

		await endStaffAccess(tx, { staffId: input.staffId, byStaffId: input.byStaffId });
		await recordEvent(tx, {
			action: 'staff.access_ended',
			actor: { type: 'staff', id: input.byStaffId },
			subjectType: 'staff',
			subjectId: input.staffId,
			...input.origin
		});
		return true;
	});
}
