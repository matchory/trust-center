import { and, gt, isNull, or, sql, type SQL } from 'drizzle-orm';
import { accessGrant } from '../db/schema';
import type { GrantState } from '../../nda-types';

/** Null for a grant that never began; `granted_at` is the approval, which an agreement can hold up. */
export const grantStartedAt = sql`(${accessGrant.expiresAt} - make_interval(secs => ${accessGrant.termDays} * 86400.0))`;

/** Includes a grant waiting on an acceptance, which `grantConfersDocument` excludes. */
export function grantIsLive(now: Date): SQL {
	return and(
		isNull(accessGrant.revokedAt),
		or(
			gt(accessGrant.expiresAt, now),
			and(
				isNull(accessGrant.expiresAt),
				isNull(accessGrant.closedAt),
				gt(accessGrant.acceptanceDueAt, now)
			)
		)
	)!;
}

export function grantIsRunning(): SQL {
	return and(isNull(accessGrant.revokedAt), gt(accessGrant.expiresAt, sql`now()`))!;
}

export function grantIsWaiting(): SQL {
	return and(
		isNull(accessGrant.expiresAt),
		isNull(accessGrant.revokedAt),
		isNull(accessGrant.closedAt)
	)!;
}

export type GrantPhase = 'running' | 'waiting' | 'ended';

/** `grantState` splits hairs for display; this is what opening something asks. */
export const grantPhase = sql<GrantPhase>`CASE
	WHEN ${grantIsRunning()} THEN 'running'
	WHEN ${grantIsWaiting()} THEN 'waiting'
	ELSE 'ended'
END`;

export function grantState(
	row: { revokedAt: Date | null; expiresAt: Date | null; acceptanceDueAt: Date | null },
	now: Date
): GrantState {
	if (row.revokedAt) return 'revoked';

	if (row.expiresAt === null) {
		// `access_grant_inert_check` guarantees a deadline; the `??` is for the type checker.
		return (row.acceptanceDueAt ?? now) <= now ? 'unaccepted' : 'pending_acceptance';
	}

	return row.expiresAt <= now ? 'expired' : 'active';
}
