import { describe, expect, it } from 'vitest';
import { answerState } from '../../src/lib/answers/state';

const DAY = 86_400_000;
const now = new Date('2026-12-12T00:00:00Z');
const ago = (days: number) => new Date(now.getTime() - days * DAY);

const base = {
	accepted: 0,
	edited: 0,
	rejectedAnswer: 0,
	reviewedAt: ago(1) as Date | null,
	reviewIntervalDays: 100,
	answerLength: 500,
	references: 1,
	published: true,
	autoSendApprovedAt: null as Date | null,
	// Written before any review these cases give it.
	contentChangedAt: ago(400),
	now
};

describe('answerState', () => {
	it('offered is accepted plus edited plus rejected answers', () => {
		const state = answerState({ ...base, accepted: 3, edited: 2, rejectedAnswer: 1 });
		expect(state).toMatchObject({ accepted: 3, offered: 6 });
	});

	it('freshness boundaries sit at exactly 0.8 and 1.0 of the interval', () => {
		const at = (days: number) => answerState({ ...base, reviewedAt: ago(days) }).freshness;
		expect(at(80)).toBe('fresh');
		expect(at(80.001)).toBe('due');
		expect(at(100)).toBe('due');
		expect(at(100.001)).toBe('stale');
		expect(answerState({ ...base, reviewedAt: null }).freshness).toBe('never_reviewed');
	});

	it('detail is thin under 80 characters and long over 2000', () => {
		const at = (answerLength: number) => answerState({ ...base, answerLength }).detail;
		expect([at(79), at(80), at(2000), at(2001)]).toEqual(['thin', 'ok', 'ok', 'long']);
	});

	it('auto-send needs approval, publication and a review that is not stale', () => {
		const approved = { ...base, autoSendApprovedAt: ago(5) };
		expect(answerState(approved).autoSend).toBe(true);
		expect(answerState({ ...approved, reviewedAt: ago(90) }).autoSend).toBe(true); // due
		expect(answerState({ ...approved, published: false }).autoSend).toBe(false);
		expect(answerState({ ...approved, reviewedAt: ago(101) }).autoSend).toBe(false);
		expect(answerState({ ...approved, reviewedAt: null }).autoSend).toBe(false);
		expect(answerState(base).autoSend).toBe(false);
	});

	it('auto-send needs the last review to be no older than the last change to the content', () => {
		const approved = { ...base, autoSendApprovedAt: ago(5), reviewedAt: ago(3) };
		const changed = answerState({ ...approved, contentChangedAt: ago(2) });
		expect(changed).toMatchObject({ autoSend: false, changedSinceReview: true });
		// Reviewed in the same instant as the change: the review read that text.
		const same = answerState({ ...approved, contentChangedAt: ago(3) });
		expect(same).toMatchObject({ autoSend: true, changedSinceReview: false });
		const before = answerState({ ...approved, contentChangedAt: ago(4) });
		expect(before).toMatchObject({ autoSend: true, changedSinceReview: false });
		// Never reviewed is its own state, not a change since a review.
		expect(answerState({ ...base, reviewedAt: null }).changedSinceReview).toBe(false);
	});

	it('attention of a never-reviewed, thin, unreferenced answer with 1 of 2 rejected is 6', () => {
		const state = answerState({
			...base,
			reviewedAt: null,
			answerLength: 10,
			references: 0,
			accepted: 1,
			rejectedAnswer: 1
		});
		expect(state.attention).toBe(6);
	});

	it('attention is 0 for a fresh, detailed, referenced answer nobody rejected', () => {
		expect(answerState(base).attention).toBe(0);
		expect(answerState({ ...base, reviewedAt: ago(90) }).attention).toBe(1);
	});
});
