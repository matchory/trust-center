let text = $state('');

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

/** A live region is read only when its text changes; the space makes a repeat a change. */
export function reworded(current: string, next: string): string {
	return next === current ? `${next}\u00a0` : next;
}
