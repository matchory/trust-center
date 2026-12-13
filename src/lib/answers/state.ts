const DAY_MS = 86_400_000;

export interface AnswerState {
	accepted: number;
	offered: number;
	freshness: 'never_reviewed' | 'fresh' | 'due' | 'stale';
	detail: 'thin' | 'ok' | 'long';
	references: number;
	/** Reviewed, but a question or answer text changed since. */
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
	/** When a question or answer text last changed (`answer.text_changed_at`). */
	textChangedAt: Date;
	now: Date;
}

/**
 * An answer's standing as its parts. It ranks (`attention`) and it reports
 * whether an approval still counts (`autoSend`); it never decides what is
 * sent, because the caller has the context and the authority.
 */
export function answerState(input: AnswerStateInput): AnswerState {
	const offered = input.accepted + input.edited + input.rejectedAnswer;

	let freshness: AnswerState['freshness'];
	if (!input.reviewedAt) {
		freshness = 'never_reviewed';
	} else {
		const age = input.now.getTime() - input.reviewedAt.getTime();
		const interval = input.reviewIntervalDays * DAY_MS;
		freshness = age <= 0.8 * interval ? 'fresh' : age <= interval ? 'due' : 'stale';
	}

	const detail = input.answerLength < 80 ? 'thin' : input.answerLength > 2000 ? 'long' : 'ok';

	const changedSinceReview =
		input.reviewedAt !== null && input.reviewedAt.getTime() < input.textChangedAt.getTime();

	// An approval given to a text nobody has looked at for longer than its
	// interval, to one no visitor can see, or to one whose text changed after its
	// last review (the approval was for what the reviewer read) does not count.
	// Publishing, tier and category leave that text as it was.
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
