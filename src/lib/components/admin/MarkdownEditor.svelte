<script lang="ts">
	import { onMount, tick } from 'svelte';
	import type { Editor } from '@milkdown/core';
	import { kept } from '#lib/admin/kept.svelte.ts';
	import { announceTyped } from '#lib/components/ui/announce-typed.ts';

	let {
		name,
		value = '',
		testId,
		label,
		onchange
	}: {
		name: string;
		label: string;
		value?: string;
		testId?: string;
		onchange?: (markdown: string) => void;
	} = $props();

	// The textarea is the form's field and the editor mirrors it, so saving works without JavaScript.
	const markdown = kept(() => value);
	/** What this component wrote last. Any other text came with a reload. */
	let own = markdown.current;
	let ready = $state(false);
	let failed = $state(false);
	let host: HTMLDivElement | undefined = $state();
	let field: HTMLTextAreaElement | undefined = $state();
	let editor: Editor | null = null;
	let readMarkdown: (() => string) | null = null;
	/** Whoever wrote last owns the value: the plain field, shown until the editor starts, or it. */
	let writtenInField = false;
	/** The editor rewrites Markdown its own way: a change undone must give back the original text. */
	let original: { text: string; written: string } | null = null;
	const written = (text: string) => (text === original?.written ? original.text : text);

	function write(next: string): void {
		own = next;
		markdown.current = next;
		onchange?.(next);
	}

	/**
	 * Milkdown updates after the keystroke's own `input` event, so the save bar needs
	 * another. From the host: one from the field would read as typed there.
	 */
	function writeFromScript(next: string): void {
		writtenInField = false;
		write(next);
		void tick().then(() => host?.dispatchEvent(new Event('input', { bubbles: true })));
	}

	export function setMarkdown(next: string): void {
		writeFromScript(next.trim());
		// ProseMirror has no supported way to swap its document from outside.
		void remount();
	}

	$effect(() => {
		if (markdown.current === own) return;
		own = markdown.current;
		onchange?.(own);
		void remount();
	});

	// One after another: two concurrent builds would leave two editors writing the field.
	let building: Promise<void> = Promise.resolve();
	let gone = false;

	function remount(): Promise<void> {
		building = building.then(async () => {
			readMarkdown = null;
			original = null;
			try {
				let built: string;
				do {
					await editor?.destroy();
					editor = null;
					if (gone || !host) return;
					built = await mount(host);
					// The plain field can be typed in until the editor is there.
				} while (built !== own);
				ready = true;
				failed = false;
			} catch (cause) {
				// Not rethrown: a rejected chain would refuse every later build.
				console.error('The text editor could not be started', cause);
				editor = null;
				readMarkdown = null;
				original = null;
				// eslint-disable-next-line svelte/no-dom-manipulating
				host?.replaceChildren();
				ready = false;
				failed = true;
			}
		});
		return building;
	}

	/** Returns the text the editor was built with. */
	async function mount(root: HTMLElement): Promise<string> {
		// Dynamic, so `@milkdown/*` never reaches a public route's bundle.
		const [
			{ Editor, rootCtx, defaultValueCtx, editorViewCtx, editorViewOptionsCtx, serializerCtx },
			commonmark,
			{ listener, listenerCtx }
		] = await Promise.all([
			import('@milkdown/core'),
			import('@milkdown/preset-commonmark'),
			import('@milkdown/plugin-listener')
		]);

		const text = own;

		editor = await Editor.make()
			.config((ctx) => {
				ctx.set(rootCtx, root);
				ctx.update(editorViewOptionsCtx, (options) => ({
					...options,
					attributes: { 'aria-label': label }
				}));
				ctx.set(defaultValueCtx, text);
				ctx.get(listenerCtx).markdownUpdated((_, next) => {
					writeFromScript(written(next.trim()));
				});
			})
			.use(listener)
			.use(subsetOnly(commonmark))
			.create();

		// Trimmed as the server stores it, so that a save brings back what the field holds.
		readMarkdown = () =>
			editor?.action((ctx) => ctx.get(serializerCtx)(ctx.get(editorViewCtx).state.doc)).trim() ??
			own;
		original = { text, written: readMarkdown() };
		writtenInField = false;
		return text;
	}

	type Preset = typeof import('@milkdown/preset-commonmark');
	/** `MilkdownPlugin` lives in `@milkdown/ctx`, which is not a direct dependency. */
	type Plugins = Parameters<Editor['use']>[0];

	// Matched by export name: a node that keeps its input rules but loses its schema throws at
	// creation.
	const EXCLUDED = [
		'blockquote',
		'image',
		'codeblock',
		'inlinecode',
		'link',
		'html',
		// Writes an empty line as `<br />`.
		'preserveemptyline'
	];

	function subsetOnly(preset: Preset): Plugins {
		// In one pass: eslint asks for `SvelteSet` when a `Set` is mutated.
		const excluded = new Set<unknown>(
			Object.entries(preset as Record<string, unknown>)
				.filter(([key]) => EXCLUDED.some((part) => key.toLowerCase().includes(part)))
				.flatMap(([, plugin]) =>
					Array.isArray(plugin) ? (plugin.flat(Infinity) as unknown[]) : [plugin]
				)
		);

		// The preset's type includes a plain function, so it does not fit `use`.
		const plugins = preset.commonmark as unknown as unknown[];
		return plugins.filter((plugin) => !excluded.has(plugin)) as Plugins;
	}

	// `markdownUpdated` is debounced, so a save straight after typing would post the old text.
	// Capturing on `document`, because `use:enhance` has already registered its handler on the form.
	function syncBeforeSubmit(event: Event): void {
		if (!field || event.target !== field.form || !readMarkdown) return;
		if (writtenInField) return;

		const next = written(readMarkdown());
		if (next !== own) write(next);
		field.value = next;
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

<div bind:this={host} data-testid="{testId}-editor"></div>
<!-- The field the form posts. -->
<textarea
	bind:this={field}
	{@attach announceTyped}
	data-testid={testId}
	{name}
	hidden={ready}
	aria-label={label}
	rows="12"
	class="w-full rounded-lg border border-line-strong bg-panel px-3 py-2 font-mono text-base text-ink {failed
		? ''
		: 'script-waiting'}"
	bind:value={
		() => markdown.current,
		(next) => {
			writtenInField = true;
			write(next);
		}
	}
	defaultValue={value}></textarea>

<!-- Not `@milkdown/theme-nord`: its stylesheet is a Tailwind build that overrides ours. -->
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
