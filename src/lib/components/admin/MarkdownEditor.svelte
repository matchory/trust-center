<script lang="ts">
	import { onMount } from 'svelte';
	import type { Editor } from '@milkdown/core';

	let {
		name,
		value = '',
		readonly = false,
		testId
	}: { name: string; value?: string; readonly?: boolean; testId?: string } = $props();

	// The textarea is the form's field and the editor mirrors it, so saving works without JavaScript.
	// svelte-ignore state_referenced_locally
	let markdown = $state(value);
	let host: HTMLDivElement | undefined = $state();
	let field: HTMLTextAreaElement | undefined = $state();
	let editor: Editor | null = null;
	let readMarkdown: (() => string) | null = null;
	/** Only script can fire `input` on the hidden field, and whoever wrote last owns the value. */
	let writtenFromOutside = false;

	export function setMarkdown(next: string): void {
		markdown = next;
		writtenFromOutside = false;
		// ProseMirror has no supported way to swap its document from outside.
		void remount();
	}

	async function remount(): Promise<void> {
		await editor?.destroy();
		editor = null;
		await mount();
	}

	async function mount(): Promise<void> {
		if (readonly || !host) return;

		// Dynamic, so `@milkdown/*` never reaches a public route's bundle.
		const [
			{ Editor, rootCtx, defaultValueCtx, editorViewCtx, serializerCtx },
			commonmark,
			{ listener, listenerCtx },
			{ nord }
		] = await Promise.all([
			import('@milkdown/core'),
			import('@milkdown/preset-commonmark'),
			import('@milkdown/plugin-listener'),
			import('@milkdown/theme-nord'),
			import('@milkdown/theme-nord/style.css')
		]);

		const root = host;

		editor = await Editor.make()
			.config(nord)
			.config((ctx) => {
				ctx.set(rootCtx, root);
				ctx.set(defaultValueCtx, markdown);
				ctx.get(listenerCtx).markdownUpdated((_, next) => {
					markdown = next;
					writtenFromOutside = false;
				});
			})
			.use(listener)
			.use(subsetOnly(commonmark))
			.create();

		readMarkdown = () =>
			editor?.action((ctx) => ctx.get(serializerCtx)(ctx.get(editorViewCtx).state.doc)) ?? markdown;
	}

	type Preset = typeof import('@milkdown/preset-commonmark');
	/** `MilkdownPlugin` lives in `@milkdown/ctx`, which is not a direct dependency. */
	type Plugins = Parameters<Editor['use']>[0];

	// Matched by export name: a node that keeps its input rules but loses its schema throws at
	// creation.
	const EXCLUDED_NODES = ['blockquote', 'image', 'codeblock', 'inlinecode', 'link', 'html'];

	function subsetOnly(preset: Preset): Plugins {
		// In one pass: eslint asks for `SvelteSet` when a `Set` is mutated.
		const excluded = new Set<unknown>(
			Object.entries(preset as Record<string, unknown>)
				.filter(([key]) => EXCLUDED_NODES.some((node) => key.toLowerCase().includes(node)))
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
		if (writtenFromOutside) return;

		markdown = readMarkdown();
		field.value = markdown;
	}

	onMount(() => {
		void mount();
		document.addEventListener('submit', syncBeforeSubmit, true);

		return () => {
			document.removeEventListener('submit', syncBeforeSubmit, true);
			void editor?.destroy();
		};
	});
</script>

{#if readonly}
	<textarea
		data-testid={testId}
		{name}
		readonly
		rows="8"
		class="w-full rounded border px-2 py-1 font-mono">{markdown}</textarea
	>
{:else}
	<div bind:this={host} data-testid="{testId}-editor" class="rounded border px-2 py-1"></div>
	<textarea
		bind:this={field}
		data-testid={testId}
		{name}
		hidden
		bind:value={markdown}
		oninput={() => (writtenFromOutside = true)}></textarea>
{/if}
