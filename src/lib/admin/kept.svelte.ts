// Edits and saves share one clock, so an edit made after a save was posted reads as newer than it.
let clock = 0;
let postedAt = 0;
let savedAt = 0;

export const postingSave = () => (postedAt = ++clock);
export const saveAnswered = (posted: number) => (savedAt = posted);

/**
 * State a component keeps for a form's hidden inputs. A reload replaces it, except where it was
 * edited after what is saved was posted. Every change must also dispatch `input` for the save bar.
 */
export function kept<T>(stored: () => T) {
	let loaded = stored();
	let value = $state.raw(loaded);
	let editedAt = 0;
	let base = $state.raw(loaded);
	let basedAt = savedAt;
	let posted = loaded;

	$effect.pre(() => {
		const next = stored();
		if (next === loaded) return;
		loaded = next;
		if (editedAt <= savedAt) value = base = next;
		else if (savedAt > basedAt) base = posted;
		basedAt = savedAt;
	});

	return {
		get current() {
			return value;
		},
		/** What `current` was edited from: the last loaded value, or what the last save posted. */
		get base() {
			return base;
		},
		set current(next: T) {
			if (postedAt > editedAt) posted = value;
			value = next;
			editedAt = ++clock;
		}
	};
}
