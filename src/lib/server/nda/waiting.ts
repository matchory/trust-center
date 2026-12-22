/** An agreement a grant owes now, and where it stands (`grantAgreements`). */
export interface OwedAgreement {
	templateId: string;
	/** It has a version in force in every enabled language, so it can be accepted. */
	signable: boolean;
	/** The earliest acceptance that counts for this holder (`validAcceptance`). */
	acceptedAt: Date | null;
}

/** What decides the fate of a grant whose term has not started. */
export interface WaitingGrant {
	acceptanceDueAt: Date;
	/** Published documents the grant could deliver. */
	deliverable: number;
	owed: readonly OwedAgreement[];
}

/**
 * - `start`: something can be downloaded and nothing owed is outstanding.
 * - `wait`: the holder has an agreement to accept, and time to do it.
 * - `close`: they had one to accept and did not, in time.
 * - `postpone`: there is nothing they could do; the wait is the operator's.
 */
export type WaitingVerdict = 'start' | 'wait' | 'close' | 'postpone';

/**
 * The one rule for a grant that waits, read by activation, the `grants:remind`
 * job and the console's badge.
 *
 * Past the deadline, what counts is when each agreement was accepted, not when
 * anybody noticed: one accepted in time starts the grant however late the next
 * page load or job run is, and one accepted afterwards — through another
 * grant, or by a colleague under domain scope — does not revive it.
 *
 * Everything else is today's reading: the agreements the documents ask for
 * now, the version in force now, the acceptance scope set now. That is a
 * decision, not an oversight. The database keeps no history of those three, so
 * "as it stood at the deadline" cannot be answered; and a new version is a new
 * agreement (§6.2), which an old acceptance does not satisfy for any other
 * grant either. So a version published between the deadline and this reading
 * closes a grant whose holder had accepted the previous one in time.
 */
export function waitingVerdict(grant: WaitingGrant, now: Date): WaitingVerdict {
	const passed = grant.acceptanceDueAt <= now;
	const accepted = (agreement: OwedAgreement) =>
		agreement.acceptedAt !== null && (!passed || agreement.acceptedAt <= grant.acceptanceDueAt);

	if (grant.owed.some((agreement) => agreement.signable && !accepted(agreement))) {
		return passed ? 'close' : 'wait';
	}
	return grant.deliverable > 0 && grant.owed.every(accepted) ? 'start' : 'postpone';
}

/**
 * The activation predicate in full (§7.4). `waitingVerdict` says whether the
 * grant may start; the other clauses stop activation *resurrecting* a grant
 * that ended for some other reason. Each has a named failure it prevents,
 * stated in `tests/unit/nda-activation.test.ts`.
 */
export function isActivatable(
	grant: Omit<WaitingGrant, 'acceptanceDueAt'> & {
		acceptanceDueAt: Date | null;
		expiresAt: Date | null;
		revokedAt: Date | null;
		closedAt: Date | null;
	},
	now: Date
): boolean {
	if (grant.expiresAt !== null) return false;
	if (grant.revokedAt !== null) return false;
	if (grant.closedAt !== null) return false;

	const { acceptanceDueAt } = grant;
	return acceptanceDueAt !== null && waitingVerdict({ ...grant, acceptanceDueAt }, now) === 'start';
}
