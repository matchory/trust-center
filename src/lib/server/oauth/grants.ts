import { and, eq, isNull } from 'drizzle-orm';
import { recordEvent } from '../audit';
import type { Db } from '../db';
import { oauthGrant } from '../db/schema';
import { rejectGrantPendingActions } from '../ops/pending';

/**
 * A person's consent for one client to act as them against one resource
 * (operations spec §Identity and OAuth), audited as the person's own act.
 */
export async function createGrant(
	db: Db,
	input: { staffId: string; clientId: string; clientHost: string; resource: string; ip?: string }
): Promise<string> {
	const [row] = await db
		.insert(oauthGrant)
		.values({
			staffUserId: input.staffId,
			clientId: input.clientId,
			clientHost: input.clientHost,
			resource: input.resource
		})
		.returning({ id: oauthGrant.id });
	await recordEvent(db, {
		action: 'oauth_grant.created',
		actor: { type: 'staff', id: input.staffId },
		subjectType: 'oauth_grant',
		subjectId: row!.id,
		ip: input.ip,
		meta: { clientHost: input.clientHost, resource: input.resource }
	});
	return row!.id;
}

/**
 * Ends a grant: its tokens stop verifying (they are checked against the
 * grant), and its undecided pending actions are rejected, so nothing it asked
 * for can still run. Audited once; a second revocation changes nothing and
 * records nothing. `byStaffId` null means the server ended it (a replayed
 * refresh token).
 */
export async function revokeGrant(
	db: Db,
	input: { grantId: string; byStaffId: string | null; reason?: string; now?: Date }
): Promise<void> {
	const now = input.now ?? new Date();
	const [row] = await db
		.update(oauthGrant)
		.set({ revokedAt: now })
		.where(and(eq(oauthGrant.id, input.grantId), isNull(oauthGrant.revokedAt)))
		.returning({ clientHost: oauthGrant.clientHost });
	if (!row) return;

	await rejectGrantPendingActions(db, { grantId: input.grantId, now });
	await recordEvent(db, {
		action: 'oauth_grant.revoked',
		actor: input.byStaffId ? { type: 'staff', id: input.byStaffId } : { type: 'system', id: null },
		subjectType: 'oauth_grant',
		subjectId: input.grantId,
		meta: {
			clientHost: row.clientHost,
			...(input.reason !== undefined && { reason: input.reason })
		}
	});
}
