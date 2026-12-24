import { formatDay } from '../format';
import { m } from '../paraglide/messages.js';
import type { AnswerState, Freshness } from './state';

export function reviewPart(freshness: Freshness, reviewedAt: Date | null, locale: string): string {
	if (!reviewedAt) return m.admin_review_state_never();
	const reviewed = { date: formatDay(reviewedAt, locale) };
	if (freshness === 'due') return m.admin_review_state_due(reviewed);
	if (freshness === 'stale') return m.admin_review_state_overdue(reviewed);
	return m.admin_review_state_reviewed(reviewed);
}

export function stateParts(state: AnswerState, reviewedAt: Date | null, locale: string): string[] {
	return [
		state.offered > 0
			? m.admin_answer_state_accepted({ accepted: state.accepted, offered: state.offered })
			: m.admin_answer_state_not_offered(),
		reviewPart(state.freshness, reviewedAt, locale),
		...(state.changedSinceReview ? [m.admin_answer_state_changed()] : []),
		m.admin_answer_state_cites({ count: state.references }),
		...(state.detail === 'thin' ? [m.admin_answer_state_thin()] : []),
		...(state.detail === 'long' ? [m.admin_answer_state_long()] : [])
	];
}
