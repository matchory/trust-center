import { tick, untrack } from 'svelte';
import { editorForm } from './editor-form.svelte.ts';

/**
 * State a component keeps for the hidden inputs of an editor's form. A reload replaces it, except
 * where it was edited after what is saved was posted.
 */
export function kept<T>(stored: () => T) {
	const form = editorForm();
	let loaded = stored();
	let value = $state.raw(loaded);
	let base = $state.raw(loaded);
	let posted = loaded;

	$effect(() =>
		form.onsave({
			posted: () => (posted = value),
			saved: () => (base = posted)
		})
	);

	$effect.pre(() => {
		const next = stored();
		if (next === loaded) return;
		loaded = next;
		// Tracked, a source that makes a new object each time would run this for ever.
		if (untrack(() => value === base)) value = base = next;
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
			value = next;
			void tick().then(() => form.read());
		}
	};
}
