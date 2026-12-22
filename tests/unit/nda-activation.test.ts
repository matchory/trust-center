import { describe, expect, it } from 'vitest';
import { isActivatable, waitingVerdict, type WaitingGrant } from '../../src/lib/server/nda/waiting';

const now = new Date('2026-06-10T12:00:00Z');
const past = new Date('2026-06-01T12:00:00Z');
const future = new Date('2026-07-01T12:00:00Z');
const before = new Date(past.getTime() - 1);
const after = new Date(past.getTime() + 1);

const owes = (signable: boolean, acceptedAt: Date | null) => ({
	templateId: 'acme',
	signable,
	acceptedAt
});
const grant = (over: Partial<WaitingGrant>): WaitingGrant => ({
	acceptanceDueAt: past,
	deliverable: 1,
	owed: [],
	...over
});

describe('what becomes of a grant whose term has not started', () => {
	it.each([
		['starts, accepted in time', grant({ owed: [owes(true, before)] }), 'start'],
		['starts, accepted at the deadline itself', grant({ owed: [owes(true, past)] }), 'start'],
		['closes, accepted too late', grant({ owed: [owes(true, after)] }), 'close'],
		['closes, never accepted', grant({ owed: [owes(true, null)] }), 'close'],
		['starts, asked for nothing', grant({}), 'start'],
		['is postponed, nothing to accept', grant({ owed: [owes(false, null)] }), 'postpone'],
		[
			'is postponed, its own part done in time',
			grant({ owed: [owes(true, before), owes(false, null)] }),
			'postpone'
		],
		[
			'closes, its own part done too late',
			grant({ owed: [owes(true, after), owes(false, null)] }),
			'close'
		],
		['is postponed, nothing to deliver', grant({ deliverable: 0 }), 'postpone']
	])('past the deadline: %s', (_, input, verdict) => {
		expect(waitingVerdict(input, now)).toBe(verdict);
	});

	it.each([
		['starts, accepted', [owes(true, before)], 'start'],
		['waits on its holder', [owes(true, null)], 'wait'],
		['waits on its holder for what they can accept', [owes(true, null), owes(false, null)], 'wait'],
		['has nothing for its holder to do', [owes(false, null)], 'postpone']
	])('before the deadline: %s', (_, owed, verdict) => {
		expect(waitingVerdict(grant({ acceptanceDueAt: future, owed }), now)).toBe(verdict);
	});
});

describe('the activation predicate', () => {
	const inert = {
		...grant({ acceptanceDueAt: future, owed: [owes(true, before)] }),
		expiresAt: null,
		revokedAt: null,
		closedAt: null
	};

	it('activates when every owed agreement is accepted', () => {
		expect(isActivatable(inert, now)).toBe(true);
	});

	it('does not activate a grant that already has a clock', () => {
		expect(isActivatable({ ...inert, expiresAt: future }, now)).toBe(false);
	});

	it('does not resurrect a grant past its deadline on a later acceptance', () => {
		// A grant approved in March and never accepted would otherwise come back
		// on a click-through in September for an unrelated request.
		expect(isActivatable({ ...inert, acceptanceDueAt: past, owed: [owes(true, after)] }, now)).toBe(
			false
		);
	});

	it('does not resurrect a revoked grant', () => {
		// Otherwise activation writes an expiry onto a revoked inert grant,
		// producing a row grantState() reports as `revoked` while it carries an
		// active clock.
		expect(isActivatable({ ...inert, revokedAt: past }, now)).toBe(false);
	});

	it('does not resurrect a closed grant', () => {
		expect(isActivatable({ ...inert, closedAt: past }, now)).toBe(false);
	});

	it('does not start a term in which nothing can be downloaded', () => {
		// Owing nothing because every document is unpublished or unresolvable
		// reads the same as owing nothing because none asks for an agreement.
		expect(isActivatable({ ...inert, owed: [], deliverable: 0 }, now)).toBe(false);
	});

	it('ignores a waived requirement, because it is not owed', () => {
		expect(isActivatable({ ...inert, owed: [] }, now)).toBe(true);
	});
});
