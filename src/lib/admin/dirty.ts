/**
 * What an editor's form holds, by input name, for the save bar to tell what a
 * person changed since the page loaded or last saved. A list per name because
 * repeated fields are `name="x"` repeated. Order is compared too: no editor
 * reorders a repeated field without changing its members, so this never counts
 * a change nobody made.
 */
export type FormSnapshot = Map<string, string[]>;

/**
 * Files are left out: an upload is never part of the one save (spec "What the
 * save bar does not cover"). So are `_`-prefixed names, which are the bar's own
 * bookkeeping (`_changed`), never something the person typed.
 */
export function snapshotOf(form: FormData): FormSnapshot {
	const snapshot: FormSnapshot = new Map();
	for (const [name, value] of form) {
		// The version the page loaded is no field a person edits: a rail action
		// (a publish, a file upload) moves it, and the save bar would then list
		// it as an unsaved change nobody made.
		if (name.startsWith('_') || name === 'expectedUpdatedAt' || typeof value !== 'string') continue;
		const values = snapshot.get(name);
		if (values) values.push(value);
		else snapshot.set(name, [value]);
	}
	return snapshot;
}

/** The names whose values differ, sorted; a name present on one side only counts. */
export function changedNames(before: FormSnapshot, after: FormSnapshot): string[] {
	const names = new Set([...before.keys(), ...after.keys()]);
	return [...names].filter((name) => !same(before.get(name), after.get(name))).sort();
}

function same(a: string[] | undefined, b: string[] | undefined): boolean {
	if (!a || !b || a.length !== b.length) return false;
	return a.every((value, index) => value === b[index]);
}
