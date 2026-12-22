export interface OwedAgreement {
	templateId: string;
	signable: boolean;
	acceptedAt: Date | null;
}

export interface WaitingGrant {
	acceptanceDueAt: Date;
	deliverable: number;
	owed: readonly OwedAgreement[];
}

/** `postpone`: there is nothing the holder could do; the wait is the operator's. */
export type WaitingVerdict = 'start' | 'wait' | 'close' | 'postpone';

/**
 * Past the deadline, what counts is when each agreement was accepted, not when it was noticed.
 * Everything else is read as it stands now, since the database keeps no history of it.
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
