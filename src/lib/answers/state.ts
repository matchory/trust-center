const DAY_MS = 86_400_000;

export type Freshness = 'never_reviewed' | 'fresh' | 'due' | 'stale';

export function reviewFreshness(
	reviewedAt: Date | null,
	intervalDays: number,
	now: Date
): Freshness {
	if (!reviewedAt) return 'never_reviewed';
	const age = now.getTime() - reviewedAt.getTime();
	const interval = intervalDays * DAY_MS;
	return age <= 0.8 * interval ? 'fresh' : age <= interval ? 'due' : 'stale';
}

export interface AnswerState {
	accepted: number;
	offered: number;
	freshness: Freshness;
	detail: 'thin' | 'ok' | 'long';
	references: number;
	changedSinceReview: boolean;
	autoSend: boolean;
	attention: number;
}

export interface AnswerStateInput {
	accepted: number;
	edited: number;
	rejectedAnswer: number;
	reviewedAt: Date | null;
	reviewIntervalDays: number;
	answerLength: number;
	references: number;
	published: boolean;
	autoSendApprovedAt: Date | null;
	textChangedAt: Date;
	now: Date;
}

export function answerState(input: AnswerStateInput): AnswerState {
	const offered = input.accepted + input.edited + input.rejectedAnswer;

	const freshness = reviewFreshness(input.reviewedAt, input.reviewIntervalDays, input.now);
	const detail = input.answerLength < 80 ? 'thin' : input.answerLength > 2000 ? 'long' : 'ok';

	const changedSinceReview =
		input.reviewedAt !== null && input.reviewedAt.getTime() < input.textChangedAt.getTime();

	const autoSend =
		input.autoSendApprovedAt !== null &&
		input.published &&
		(freshness === 'fresh' || freshness === 'due') &&
		!changedSinceReview;

	const attention =
		(freshness === 'stale' || freshness === 'never_reviewed' ? 3 : freshness === 'due' ? 1 : 0) +
		(detail === 'thin' ? 1 : 0) +
		(input.references === 0 ? 1 : 0) +
		(2 * input.rejectedAnswer) / Math.max(1, offered);

	return {
		accepted: input.accepted,
		offered,
		freshness,
		detail,
		references: input.references,
		changedSinceReview,
		autoSend,
		attention
	};
}
