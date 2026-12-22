<script lang="ts">
	import { onMount, tick } from 'svelte';
	// Type-only, so nothing from `@milkdown/*` reaches the bundle from here —
	// the value imports below are dynamic on purpose (§10.4).
	import type { Editor } from '@milkdown/core';

	let {
		name,
		value = '',
		readonly = false,
		testId,
		label,
		onchange
	}: {
		name: string;
		/** The editing surface's name: it is no form control a `<label>` could name. */
		label: string;
		value?: string;
		readonly?: boolean;
		testId?: string;
		/** Every new text, from typing, an import or a script: the page's live preview. */
		onchange?: (markdown: string) => void;
	} = $props();

	// The textarea is the form's field and the editor's mirror. Keeping it means
	// `?/saveBody` never learns that the editor exists — the POST shape is the
	// one Phase 3b established, and a body typed into a browser with JavaScript
	// disabled still submits.
	// The prop seeds the editor once; every later change comes through
	// `setMarkdown`, which the page calls when an import returns.
	// svelte-ignore state_referenced_locally
	let markdown = $state(value);
	/** An editor stands over the field, which until then is the way to write. */
	let ready = $state(false);
	/** The editor could not be built, so the field is no longer kept back for it. */
	let failed = $state(false);
	let host: HTMLDivElement | undefined = $state();
	let field: HTMLTextAreaElement | undefined = $state();
	let editor: Editor | null = null;
	/** Serialises the live ProseMirror document; null until the editor mounts. */
	let readMarkdown: (() => string) | null = null;
	/**
	 * Whether something other than the editor wrote the field last. An `input`
	 * event on a hidden textarea cannot come from a person — Svelte's binding
	 * writes the property without dispatching one — so the only source is script:
	 * a paste of raw Markdown, or a client with the editor disabled. Whoever
	 * wrote last owns the value, because the field is what the form posts and
	 * §5.1 puts the control at the server, not at the editor's schema.
	 */
	let writtenFromOutside = false;
	/**
	 * The text the editor was built from, and how the editor writes that same
	 * document. The two differ in a closing line break or a list's marker, so a
	 * text changed and put back would otherwise read as an edit nobody made.
	 */
	let original: { text: string; written: string } | null = null;
	const written = (text: string) => (text === original?.written ? original.text : text);

	/**
	 * The editor's document reached the field: tell the page, then let the save
	 * bar re-read the form. Milkdown's update is debounced past the keystroke's
	 * own `input` event, which the bar read while the field still held the text
	 * before it; the event is the host's, since one from the field would read
	 * as a script having written it.
	 */
	function changed(): void {
		onchange?.(markdown);
		void tick().then(() => host?.dispatchEvent(new Event('input', { bubbles: true })));
	}

	/** Called from the page when an import returns a new body for this locale. */
	export function setMarkdown(next: string): void {
		markdown = next;
		writtenFromOutside = false;
		changed();
		// Replacing the document from outside means tearing the editor down and
		// building it again: ProseMirror owns its DOM and there is no supported
		// way to swap a document under it without losing the selection anyway.
		void remount();
	}

	// One after another: building an editor waits for its imports, and a text
	// that arrived meanwhile once left two in the same place, each writing the
	// field. The last one built is built from the newest text.
	let building: Promise<void> = Promise.resolve();
	let gone = false;

	function remount(): Promise<void> {
		building = building.then(async () => {
			readMarkdown = null;
			original = null;
			try {
				await editor?.destroy();
				editor = null;
				if (gone) return;
				await mount();
				ready = editor !== null;
				failed = false;
			} catch (cause) {
				// Said and not thrown: a rejected chain would refuse every later
				// build too. The field takes over, holding the text as it is.
				console.error('The text editor could not be started', cause);
				editor = null;
				readMarkdown = null;
				original = null;
				// What a half-built editor left behind: this element is the editor's,
				// and Svelte puts nothing in it.
				// eslint-disable-next-line svelte/no-dom-manipulating
				host?.replaceChildren();
				ready = false;
				failed = true;
			}
		});
		return building;
	}

	async function mount(): Promise<void> {
		if (readonly || !host) return;

		// Dynamic, so `@milkdown/*` lands in an admin chunk and no public route
		// ever loads it (§10.4). Static imports here would put it in the shared
		// entry and break that guarantee silently.
		const [
			{ Editor, rootCtx, defaultValueCtx, editorViewCtx, editorViewOptionsCtx, serializerCtx },
			commonmark,
			{ listener, listenerCtx }
		] = await Promise.all([
			import('@milkdown/core'),
			import('@milkdown/preset-commonmark'),
			import('@milkdown/plugin-listener')
		]);

		const root = host;
		const text = markdown;

		editor = await Editor.make()
			.config((ctx) => {
				ctx.set(rootCtx, root);
				ctx.update(editorViewOptionsCtx, (options) => ({
					...options,
					attributes: { 'aria-label': label }
				}));
				ctx.set(defaultValueCtx, text);
				ctx.get(listenerCtx).markdownUpdated((_, next) => {
					markdown = written(next);
					writtenFromOutside = false;
					changed();
				});
			})
			.use(listener)
			.use(subsetOnly(commonmark))
			.create();

		readMarkdown = () =>
			editor?.action((ctx) => ctx.get(serializerCtx)(ctx.get(editorViewCtx).state.doc)) ?? markdown;
		original = { text, written: readMarkdown() };
	}

	type Preset = typeof import('@milkdown/preset-commonmark');
	/**
	 * What `Editor.use` accepts, read off the method because `@milkdown/ctx` —
	 * where `MilkdownPlugin` lives — is not a direct dependency of this project.
	 */
	type Plugins = Parameters<Editor['use']>[0];

	/**
	 * The nodes §5.1 leaves out of the subset. Matched against the preset's own
	 * export names rather than listed plugin by plugin, because every node ships
	 * a schema, attributes, a keymap, input rules and commands — and dropping a
	 * schema while keeping the input rule that looks its type up throws at
	 * creation, which is a blank editor rather than a message.
	 */
	const EXCLUDED_NODES = ['blockquote', 'image', 'codeblock', 'inlinecode', 'link', 'html'];

	/**
	 * §5.1: the editor must not offer what the server is going to refuse — an
	 * offer accepted and then rejected is a worse failure than one never made.
	 * This is a convenience and never the control; `parseAgreementBody` is, and
	 * the preview beside the editor is what an author actually checks. No GFM
	 * preset is loaded at all, which is what keeps tables out (P3.24).
	 */
	function subsetOnly(preset: Preset): Plugins {
		// Built in one pass rather than filled with `add`, because eslint reads a
		// mutated `Set` as reactive state and asks for `SvelteSet`; this one is a
		// local lookup table that never outlives the call.
		const excluded = new Set<unknown>(
			Object.entries(preset as Record<string, unknown>)
				.filter(([key]) => EXCLUDED_NODES.some((node) => key.toLowerCase().includes(node)))
				.flatMap(([, plugin]) =>
					Array.isArray(plugin) ? (plugin.flat(Infinity) as unknown[]) : [plugin]
				)
		);

		// Cast rather than typed: `commonmark` is declared as a union array that
		// includes `sanitizeLinkHref`, a plain `(href) => string`, so the preset's
		// own type is not assignable to the `use` it exists to be passed to —
		// filter or no filter.
		const plugins = preset.commonmark as unknown as unknown[];
		return plugins.filter((plugin) => !excluded.has(plugin)) as Plugins;
	}

	/**
	 * `markdownUpdated` is debounced — measured empty a whole animation frame
	 * after a keystroke — so a save clicked straight after typing posts the
	 * document as it was before, and the save reports success over a body nobody
	 * wrote. §16 named this as the hazard of putting ProseMirror over a form
	 * field: it does not fail, it loses the last edit quietly.
	 *
	 * Serialising at submit time closes it. The listener is on `document` in the
	 * capture phase because `use:enhance` registers its own submit handler on the
	 * form while this component is still waiting for its dynamic imports — a
	 * listener added to the form later would run after enhance had already read
	 * the field.
	 */
	function syncBeforeSubmit(event: Event): void {
		if (!field || event.target !== field.form || !readMarkdown) return;
		if (writtenFromOutside) return;

		markdown = written(readMarkdown());
		field.value = markdown;
	}

	onMount(() => {
		void remount();
		document.addEventListener('submit', syncBeforeSubmit, true);

		return () => {
			document.removeEventListener('submit', syncBeforeSubmit, true);
			gone = true;
			void remount();
		};
	});
</script>

{#if readonly}
	<textarea
		data-testid={testId}
		{name}
		readonly
		rows="8"
		class="w-full rounded-lg border border-line-strong px-3 py-2 font-mono">{markdown}</textarea
	>
{:else}
	<div bind:this={host} data-testid="{testId}-editor"></div>
	<!-- Hidden, not absent: this is the field the form posts, and the editor is
	     a view over it. Shown while there is no editor, which without a script is
	     always; with one it is held back a moment, so it does not flash up before
	     the editor (app.css). The default follows the text, because a save resets
	     its form and would otherwise leave the field empty. -->
	<textarea
		bind:this={field}
		data-testid={testId}
		{name}
		hidden={ready}
		aria-label={label}
		rows="12"
		class="w-full rounded-lg border border-line-strong bg-panel px-3 py-2 font-mono text-base text-ink {failed
			? ''
			: 'script-waiting'}"
		bind:value={markdown}
		defaultValue={markdown}
		oninput={(event) => {
			writtenFromOutside = true;
			onchange?.(event.currentTarget.value);
		}}></textarea>
{/if}

<!-- What ProseMirror needs to work, and the text styled as `AgreementBody` sets
     it in the preview beside it. Not `@milkdown/theme-nord`: its stylesheet is a
     whole Tailwind build, whose `.hidden` came after ours and took the
     console's sidebar away on this page. -->
<style>
	div :global(.ProseMirror) {
		min-height: 12rem;
		padding: 0.5rem 0.75rem;
		border: 1px solid var(--ui-line-strong);
		border-radius: 0.5rem;
		background-color: var(--ui-panel);
		white-space: break-spaces;
		overflow-wrap: break-word;
		font-variant-ligatures: none;
	}

	div :global(.ProseMirror > * + *) {
		margin-top: 0.75rem;
	}

	div :global(.ProseMirror :is(h1, h2, h3, h4, h5, h6)) {
		font-size: inherit;
		font-weight: 600;
	}

	div :global(.ProseMirror > * + :is(h1, h2, h3, h4, h5, h6)) {
		margin-top: 1.5rem;
	}

	div :global(.ProseMirror h1) {
		font-size: var(--text-xl);
	}

	div :global(.ProseMirror h2) {
		font-size: var(--text-lg);
	}

	div :global(.ProseMirror :is(ul, ol)) {
		padding-left: 1.5rem;
		list-style: disc;
	}

	div :global(.ProseMirror ol) {
		list-style: decimal;
	}
</style>
