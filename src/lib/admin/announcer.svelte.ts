let text = $state('');

/**
 * The console's live region, drawn by the layout. For an outcome whose own
 * element may be gone by the time there is something to say: a deleted row
 * takes a region inside it along, and a region inserted together with its text
 * is often not read.
 */
export const announcer = {
	get text() {
		return text;
	},
	say(next: string) {
		text = reworded(text, next);
	},
	clear() {
		text = '';
	}
};

/**
 * `next`, or `next` with a trailing space where that is what already stands: a
 * live region is read when its text changes, so the same sentence twice would
 * be silent the second time. The space changes the text and not what is read.
 */
export function reworded(current: string, next: string): string {
	return next === current ? `${next}\u00a0` : next;
}
