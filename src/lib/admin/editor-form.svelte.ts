import { createContext } from 'svelte';
import {
	changedNames,
	drawnSnapshot,
	EMPTY,
	putBack,
	savedSnapshot,
	snapshotOf,
	type FormSnapshot
} from './dirty.ts';

interface SaveListener {
	posted: () => void;
	saved: () => void;
}

/** What is saved of an editor's form and what its fields hold. The fields stay the source. */
export class EditorForm {
	element = $state.raw<HTMLFormElement | null>(null);
	problem = $state<'unanswered' | 'signed-out' | 'overtaken' | null>(null);

	#saved = $state.raw<FormSnapshot>(EMPTY);
	// As the last event left the form: a reload writes to the fields without one.
	#typed = $state.raw<FormSnapshot>(EMPTY);
	/** What a running save posted. */
	#sent: FormSnapshot | null = null;
	#listeners: SaveListener[] = [];

	readonly changed = $derived(changedNames(this.#saved, this.#typed));
	readonly dirty = $derived(this.changed.length > 0);

	get saving() {
		return this.#sent !== null;
	}

	/** What the field holds, changed or not. Undefined until the page has started. */
	value(name: string): string | undefined {
		return this.#typed.get(name)?.[0];
	}

	/** The locales in which every one of `fields` holds a text. */
	filled(locales: readonly string[], fields: readonly string[]): string[] {
		return locales.filter((locale) =>
			fields.every((field) => this.value(`${field}.${locale}`)?.trim())
		);
	}

	/** The form as it was just drawn, for this item or after a discard. */
	open() {
		this.#sent = null;
		this.#saved = this.element ? drawnSnapshot(this.element) : EMPTY;
		this.read();
	}

	read() {
		this.#typed = this.#fields();
		if (!this.dirty) this.problem = null;
	}

	posting(data: FormData) {
		this.#typed = this.#sent = snapshotOf(data);
		this.problem = null;
		for (const { posted } of this.#listeners) posted();
	}

	/** The server stored what was posted. The page has not reloaded yet. */
	stored() {
		for (const { saved } of this.#listeners) saved();
	}

	/** After a reload. True when it wrote over a change, which is then put back. */
	reloaded(): boolean {
		const after = savedSnapshot(this.#sent ?? this.#saved, this.#typed, this.#fields());
		const lost = after.overwritten.map((name) => [name, this.#typed.get(name) ?? []] as const);
		this.#saved = after.saved;
		for (const [name, values] of lost) putBack(this.element!, name, values);
		this.read();
		return lost.length > 0;
	}

	answered() {
		this.#sent = null;
	}

	onsave(listener: SaveListener) {
		this.#listeners.push(listener);
		return () => {
			this.#listeners = this.#listeners.filter((other) => other !== listener);
		};
	}

	#fields(): FormSnapshot {
		return this.element ? snapshotOf(new FormData(this.element)) : EMPTY;
	}
}

export const [editorForm, setEditorForm, hasEditorForm] = createContext<EditorForm>();
