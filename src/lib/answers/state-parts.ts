import { formatDay } from '../format';
import { m } from '../paraglide/messages.js';
import type { AnswerState } from './state';

/**
 * An answer's state as the sentences the console shows for it, one per part.
 * One place for both the answer's own page and the attention list, so the same
 * answer is never described in two wordings.
 */
export function stateParts(state: AnswerState, reviewedAt: Date | null, locale: string): string[] {
	const reviewed = reviewedAt ? { date: formatDay(reviewedAt, locale) } : null;
	return [
		state.offered > 0
			? m.admin_answer_state_accepted({ accepted: state.accepted, offered: state.offered })
			: m.admin_answer_state_not_offered(),
		reviewed === null
			? m.admin_answer_state_never_reviewed()
			: state.freshness === 'fresh'
				? m.admin_answer_state_fresh(reviewed)
				: state.freshness === 'due'
					? m.admin_answer_state_due(reviewed)
					: m.admin_answer_state_stale(reviewed),
		...(state.changedSinceReview ? [m.admin_answer_state_changed()] : []),
		m.admin_answer_state_cites({ count: state.references }),
		...(state.detail === 'thin' ? [m.admin_answer_state_thin()] : []),
		...(state.detail === 'long' ? [m.admin_answer_state_long()] : [])
	];
}
