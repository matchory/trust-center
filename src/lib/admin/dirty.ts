import { drawnValue, typedEarly } from '#lib/components/ui/announce-typed.ts';

export type FormSnapshot = ReadonlyMap<string, string[]>;
export const EMPTY: FormSnapshot = new Map();

export function snapshotOf(form: FormData): Map<string, string[]> {
	const snapshot = new Map<string, string[]>();
	for (const [name, value] of form) {
		// A rail action moves the version, which would then read as an unsaved change.
		if (name.startsWith('_') || name === 'expectedUpdatedAt' || typeof value !== 'string') continue;
		const values = snapshot.get(name);
		if (values) values.push(value);
		else snapshot.set(name, [value]);
	}
	return snapshot;
}

/** What the page was drawn with, also where somebody typed or picked before it had started. */
export function drawnSnapshot(form: HTMLFormElement): FormSnapshot {
	const snapshot = snapshotOf(new FormData(form));
	for (const field of form.elements) {
		const name = field.getAttribute('name') ?? '';
		if (!snapshot.has(name)) continue;
		if (field instanceof HTMLSelectElement) {
			const drawn = [...field.options].filter((option) => option.defaultSelected);
			if (drawn.length > 0)
				snapshot.set(
					name,
					drawn.map((option) => option.value)
				);
		} else if (field instanceof HTMLInputElement && field.type === 'radio') {
			if (field.defaultChecked) snapshot.set(name, [field.value]);
		} else if (typedEarly.has(field)) {
			snapshot.set(name, [drawnValue(field as HTMLInputElement | HTMLTextAreaElement)]);
		}
	}
	return snapshot;
}

export function changedNames(before: FormSnapshot, after: FormSnapshot): string[] {
	const names = new Set([...before.keys(), ...after.keys()]);
	return [...names].filter((name) => !same(before.get(name), after.get(name))).sort();
}

/** Says what a save shall do, so once saved it is empty again. */
const COMMAND = 'logoChange';

/**
 * After a save: what was posted counts as saved, as the server stored it. A field in `overwritten`
 * was changed since and lost that change to the reload.
 */
export function savedSnapshot(
	posted: FormSnapshot,
	typed: FormSnapshot,
	reloaded: FormSnapshot
): { saved: FormSnapshot; overwritten: string[] } {
	const saved = new Map(reloaded);
	const overwritten: string[] = [];
	for (const name of changedNames(posted, typed)) {
		if (!same(reloaded.get(name), typed.get(name))) overwritten.push(name);
		else if (posted.has(name)) saved.set(name, name === COMMAND ? [''] : posted.get(name)!);
		else saved.delete(name);
	}
	return { saved, overwritten };
}

/** Hidden inputs are skipped: their component draws them from its own state (`kept`). */
export function putBack(form: HTMLFormElement, name: string, values: readonly string[]): void {
	let next = 0;
	for (const field of form.elements) {
		if (field.getAttribute('name') !== name) continue;
		if (field instanceof HTMLSelectElement) {
			for (const option of field.options) option.selected = values.includes(option.value);
		} else if (field instanceof HTMLTextAreaElement) {
			field.value = values[next++] ?? '';
		} else if (field instanceof HTMLInputElement && field.type !== 'hidden') {
			if (field.type === 'radio' || field.type === 'checkbox') {
				const checked = values.includes(field.value);
				if (field.checked === checked) continue;
				field.checked = checked;
				// A radio's `change` says that it was picked.
				if (field.type === 'radio' && !checked) continue;
			} else {
				field.value = values[next++] ?? '';
			}
		} else {
			continue;
		}
		field.dispatchEvent(new Event('input', { bubbles: true }));
		field.dispatchEvent(new Event('change', { bubbles: true }));
	}
}

function same(a: string[] | undefined, b: string[] | undefined): boolean {
	if (!a || !b) return a === b;
	if (a.length !== b.length) return false;
	return a.every((value, index) => value === b[index]);
}
