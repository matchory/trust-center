import { and, eq, isNull } from 'drizzle-orm';
import type { AuditReason } from '../../admin/audit-subject';
import { newSecret, tokenDigest } from '../crypto/token';
import { staffSession, staffUser } from '../db/schema';
import { endChatAccess } from './chat-access';
import type { Db } from '../db';
import { revokeStaffGrants } from '../oauth/grants';
import type { StaffRole } from './roles';

export const SESSION_COOKIE = '__Host-tc_staff_session';

// Set and delete share this object: browsers silently reject a `__Host-` cookie, deletions
// included, that lacks `Secure` or `Path=/`.
export const STAFF_COOKIE_OPTIONS = {
	path: '/',
	httpOnly: true,
	sameSite: 'lax',
	secure: true
} as const;

export type StaffUser = typeof staffUser.$inferSelect;

/** `role` is for a new row only: `reconcileLogin` sets it once SCIM's groups are read. */
export async function upsertStaffUser(
	db: Db,
	input: { oidcSub: string; email: string; name: string; role: StaffRole }
): Promise<StaffUser> {
	const [row] = await db
		.insert(staffUser)
		.values({
			oidcSub: input.oidcSub,
			email: input.email,
			name: input.name,
			role: input.role
		})
		.onConflictDoUpdate({
			target: staffUser.oidcSub,
			set: {
				email: input.email,
				name: input.name
			}
		})
		.returning();

	if (!row) throw new Error('failed to upsert staff user');
	return row;
}

// Only for a sign-in let through: a refused one would otherwise keep the person's agents alive.
export async function recordStaffLogin(db: Db, staffUserId: string): Promise<void> {
	await db.update(staffUser).set({ lastLoginAt: new Date() }).where(eq(staffUser.id, staffUserId));
}

export async function createStaffSession(
	db: Db,
	input: { staffUserId: string; ttlHours: number; ip?: string; ua?: string }
): Promise<{ token: string; expiresAt: Date }> {
	const token = newSecret();
	const expiresAt = new Date(Date.now() + input.ttlHours * 60 * 60 * 1000);

	await db.insert(staffSession).values({
		tokenHash: tokenDigest(token),
		staffUserId: input.staffUserId,
		expiresAt,
		ip: input.ip ?? null,
		ua: input.ua ?? null
	});

	return { token, expiresAt };
}

export async function validateStaffSession(
	db: Db,
	token: string
): Promise<{ user: StaffUser; expiresAt: Date } | null> {
	const [row] = await db
		.select({ session: staffSession, user: staffUser })
		.from(staffSession)
		.innerJoin(staffUser, eq(staffSession.staffUserId, staffUser.id))
		.where(and(eq(staffSession.tokenHash, tokenDigest(token)), isNull(staffSession.revokedAt)))
		.limit(1);

	if (!row) return null;
	if (row.session.expiresAt.getTime() <= Date.now()) return null;
	if (row.user.disabledAt !== null) return null;

	return { user: row.user, expiresAt: row.session.expiresAt };
}

export async function revokeAllStaffSessions(db: Db, staffUserId: string): Promise<void> {
	await db
		.update(staffSession)
		.set({ revokedAt: new Date() })
		.where(and(eq(staffSession.staffUserId, staffUserId), isNull(staffSession.revokedAt)));
}

/**
 * For someone who may no longer sign in but is not disabled. Without clearing `last_login_at` an
 * assertion exchange could reconnect their agents. Returns the role they held.
 */
export async function endStaffAccess(
	db: Db,
	input: { staffId: string; reason?: AuditReason; byScimSecretId?: string; byStaffId?: string }
): Promise<string | undefined> {
	return db.transaction(async (tx) => {
		const [staff] = await tx
			.select({ role: staffUser.role })
			.from(staffUser)
			.where(eq(staffUser.id, input.staffId))
			.for('update');
		await tx.update(staffUser).set({ lastLoginAt: null }).where(eq(staffUser.id, input.staffId));
		await revokeAllStaffSessions(tx as unknown as Db, input.staffId);
		await revokeStaffGrants(tx as unknown as Db, input);
		await endChatAccess(tx as unknown as Db, input);
		return staff?.role;
	});
}

export async function revokeStaffSession(db: Db, token: string): Promise<void> {
	await db
		.update(staffSession)
		.set({ revokedAt: new Date() })
		.where(eq(staffSession.tokenHash, tokenDigest(token)));
}
