import { inArray } from 'drizzle-orm';
import { blockedGrants } from './blocked';
import { accessGrant } from '../db/schema';
import { grantAgreements } from '../nda/acceptance';
import type { GrantDisplayState, GrantState } from '../../nda-types';
import type { Db } from '../db';

/**
 * What the console says about each grant, for every screen that shows a badge.
 *
 * `grantState` reads the grant's own columns, and those cannot tell why a term
 * has not started: "waiting for agreement" is true only while the holder has
 * one to accept. The rest is read from what the grant owes now, the derivation
 * the portal and the job use, so the badge never names a person for something
 * the operator has to do.
 */
export async function grantDisplayStates(
	db: Db,
	grants: readonly { id: string; state: GrantState }[],
	locales: readonly string[],
	/** `blockedGrants`' answer, where the caller already has it. */
	known?: ReadonlyMap<string, unknown>
): Promise<Map<string, GrantDisplayState>> {
	const pending = grants.filter((grant) => grant.state === 'pending_acceptance');
	const [blocked, agreements] = await Promise.all([
		known ?? blockedGrants(db, locales),
		pending.length === 0
			? new Map<string, never>()
			: grantAgreements(
					db,
					inArray(
						accessGrant.id,
						pending.map((grant) => grant.id)
					),
					{ locales }
				)
	]);

	return new Map(
		grants.map(({ id, state }) => {
			if (blocked.has(id)) return [id, 'blocked'];
			if (state !== 'pending_acceptance') return [id, state];

			const now = agreements.get(id);
			if (!now || now.deliverable === 0) return [id, 'undeliverable'];
			return [id, now.owed.every((row) => row.accepted) ? 'ready' : state];
		})
	);
}
