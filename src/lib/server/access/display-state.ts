import { and, inArray } from 'drizzle-orm';
import { blockedGrants } from './blocked';
import { grantIsWaiting } from './grants';
import { accessGrant } from '../db/schema';
import { grantAgreements, type GrantAgreements } from '../nda/acceptance';
import { waitingVerdict } from '../nda/waiting';
import type { GrantDisplayState, GrantState } from '../../nda-types';
import type { Db } from '../db';

/**
 * An agreement nobody can accept blocks a waiting grant outright, but a running one only
 * when none of its documents stays reachable.
 */
export async function grantDisplayStates(
	db: Db,
	grants: readonly { id: string; state: GrantState }[],
	locales: readonly string[],
	known?: ReadonlyMap<string, unknown>
): Promise<Map<string, GrantDisplayState>> {
	// `unaccepted` too: until the job ends a grant past its deadline, it may still start or be kept.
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
							grantIsWaiting()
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
