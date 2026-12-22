import { publishedState } from './publishing.ts';

export type SubprocessorState = 'draft' | 'announced' | 'published' | 'hidden';

export function subprocessorState(
	row: { published: boolean; startedAt: Date | null },
	shownIn: readonly string[],
	now: Date = new Date()
): SubprocessorState {
	const state = publishedState(row.published, shownIn);
	if (state !== 'published') return state;
	return row.startedAt && row.startedAt.getTime() > now.getTime() ? 'announced' : 'published';
}
