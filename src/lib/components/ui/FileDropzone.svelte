<script lang="ts">
	import { onMount } from 'svelte';
	import { hydration } from '#lib/hydration.svelte.ts';
	import { m } from '#lib/paraglide/messages.js';

	let { class: className = '', children }: { class?: string; children: import('svelte').Snippet } =
		$props();

	let over = $state(false);
	let chosen = $state<string[]>([]);
	let zone: HTMLLabelElement;
	let input: HTMLInputElement | null = null;

	/** For whoever empties or fills the input by script, which fires no `change`. */
	export function refresh() {
		chosen = [...(input?.files ?? [])].map((file) => file.name);
	}

	onMount(() => {
		input = zone.querySelector<HTMLInputElement>('input[type=file]');
		refresh();
		// A form reset fires no `change`. `input.form`, as the input may sit outside its form.
		const form = input?.form;
		const clear = () => (chosen = []);
		form?.addEventListener('reset', clear);
		return () => form?.removeEventListener('reset', clear);
	});
</script>

<!-- The input is only visually hidden, so it stays in the tab order. Without JavaScript it is drawn,
     as nothing else would name the chosen file. -->
<label
	bind:this={zone}
	class="relative grid cursor-pointer gap-1 rounded-lg border border-dashed px-4 py-5 text-sm focus-within:ring-2 focus-within:ring-accent
		{hydration.done ? '[&_input[type=file]]:sr-only' : ''}
		{over ? 'border-accent bg-accent-surface' : 'border-line'}{className ? ` ${className}` : ''}"
	onchange={refresh}
	ondragover={(event) => {
		event.preventDefault();
		over = true;
	}}
	ondragleave={() => (over = false)}
	ondrop={(event) => {
		event.preventDefault();
		over = false;
		if (input && event.dataTransfer) {
			input.files = event.dataTransfer.files;
			// Assigning `files` fires no event.
			input.dispatchEvent(new Event('change', { bubbles: true }));
		}
	}}
>
	{@render children()}
	{#if hydration.done}
		<span class="mt-1 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
			<span
				aria-hidden="true"
				class="inline-flex min-h-8 items-center rounded-lg border border-line-strong bg-panel px-2.5 py-0.5 text-base font-medium text-ink"
			>
				{chosen.length > 0 ? m.admin_file_choose_other() : m.admin_file_choose()}
			</span>
			<span class="min-w-0 truncate text-ink-muted" aria-live="polite" data-testid="file-chosen">
				{chosen.length > 0 ? chosen.join(', ') : m.admin_file_none()}
			</span>
		</span>
	{/if}
</label>
