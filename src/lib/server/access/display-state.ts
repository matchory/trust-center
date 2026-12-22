import { and, inArray, isNull } from 'drizzle-orm';
import { blockedGrants } from './blocked';
import { accessGrant } from '../db/schema';
import { grantAgreements, type GrantAgreements } from '../nda/acceptance';
import { waitingVerdict } from '../nda/waiting';
import type { GrantDisplayState, GrantState } from '../../nda-types';
import type { Db } from '../db';

/**
 * What the console says about each grant, for every screen that shows a badge.
 *
 * `grantState` reads the grant's own columns, and those cannot tell why a term
 * has not started: "waiting for agreement" is true only while the holder has
 * one to accept. The rest is read from what the grant owes now, by the rule
 * the job ends or starts it by (`waitingVerdict`), so the badge never names a
 * person for something the operator has to do.
 *
 * An agreement nobody can accept blocks a grant that has not begun outright: its
 * term starts with all it owes accepted. One that runs is only as blocked as
 * its documents, so a broad grant with one of them held up is still active, and
 * the notice that names the agreement (`blockedGrants`) says what is wrong.
 */
export async function grantDisplayStates(
	db: Db,
	grants: readonly { id: string; state: GrantState }[],
	locales: readonly string[],
	/** `blockedGrants`' answer, where the caller already has it. */
	known?: ReadonlyMap<string, unknown>
): Promise<Map<string, GrantDisplayState>> {
	// `unaccepted` too: until the job has ended a grant past its deadline, it may
	// still start or be kept, and the badge must not say otherwise.
	const waiting = grants.filter(
		(grant) => grant.state === 'pending_acceptance' || grant.state === 'unaccepted'
	);
	const open =
		waiting.length === 0
			? []
			: await db
					.select({ id: accessGrant.id, acceptanceDueAt: accessGrant.acceptanceDueAt })
					.from(accessGrant)
					.where(
						and(
							inArray(
								accessGrant.id,
								waiting.map((grant) => grant.id)
							),
							isNull(accessGrant.expiresAt),
							isNull(accessGrant.revokedAt),
							isNull(accessGrant.closedAt)
						)
					);
	const blocked = known ?? (await blockedGrants(db, locales));
	const asked = [
		...open.map((grant) => grant.id),
		...grants
			.filter((grant) => grant.state === 'active' && blocked.has(grant.id))
			.map(({ id }) => id)
	];
	const agreements =
		asked.length === 0
			? new Map<string, GrantAgreements>()
			: await grantAgreements(db, inArray(accessGrant.id, asked), { locales });
	const deadlines = new Map(open.map((grant) => [grant.id, grant.acceptanceDueAt!]));
	const now = new Date();

	return new Map(
		grants.map(({ id, state }) => {
			if (blocked.has(id)) {
				return [id, state === 'active' && agreements.get(id)?.reachable ? state : 'blocked'];
			}
			const acceptanceDueAt = deadlines.get(id);
			if (!acceptanceDueAt) return [id, state];

			const owed = agreements.get(id)?.owed ?? [];
			const deliverable = agreements.get(id)?.deliverable ?? 0;
			switch (waitingVerdict({ acceptanceDueAt, deliverable, owed }, now)) {
				case 'start':
					return [id, 'ready'];
				case 'postpone':
					return [id, owed.some((row) => !row.signable) ? 'blocked' : 'undeliverable'];
				default:
					return [id, state];
			}
		})
	);
}
