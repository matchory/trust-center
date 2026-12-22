<script lang="ts">
	import { onMount } from 'svelte';
	import { m } from '#lib/paraglide/messages.js';

	/**
	 * A6's and A7's dashed replacement target.
	 *
	 * A drop target **around** the caller's own `<input type="file">` rather
	 * than instead of it: with no JavaScript the input is still there and still
	 * works, which is why neither call site's test id had to move. The handlers
	 * only assign what was dropped to the input the form already posts.
	 *
	 * The caller keeps the input — its `name`, `accept`, `required` and test id
	 * are the form's business — and this owns the three handlers, the highlight
	 * and the flag that drives it. That flag was a page-level `$state` in both
	 * copies of this before phase 6, once per locale on the document editor and
	 * once on branding.
	 */
	let { class: className = '', children }: { class?: string; children: import('svelte').Snippet } =
		$props();

	let over = $state(false);
	/** What the input holds, by name: the browser's own "No file chosen" is hidden with it. */
	let chosen = $state<string[]>([]);
	/**
	 * Drawn only once this script runs: without it nothing would follow the
	 * input to say which file it holds, and "no file chosen" would stay on
	 * screen after one was, so the page without JavaScript keeps the native
	 * control, which says it itself.
	 */
	let drawn = $state(false);
	let zone = $state<HTMLLabelElement>();
	onMount(() => {
		drawn = true;
		// A form reset empties the input without a `change` event, so the names
		// shown would outlive the files.
		// `input.form`, not the nearest ancestor: an input may name its form by
		// the `form` attribute from outside it.
		const form = zone?.querySelector<HTMLInputElement>('input[type=file]')?.form;
		const clear = () => (chosen = []);
		form?.addEventListener('reset', clear);
		return () => form?.removeEventListener('reset', clear);
	});
</script>

<!-- The native control's text ("Choose File", "No file chosen") is the
     browser's, in the browser's language and look, so once the script runs the
     input is visually hidden rather than drawn: it stays in the tab order and in
     the form, the label around it opens the picker on a click anywhere in the
     zone, and the zone shows the focus ring the input would. The button below
     is drawing only; the label is what is pressed. -->
<label
	bind:this={zone}
	class="relative grid cursor-pointer gap-1 rounded-lg border border-dashed px-4 py-5 text-sm focus-within:ring-2 focus-within:ring-accent
		{drawn ? '[&_input[type=file]]:sr-only' : ''}
		{over ? 'border-accent bg-accent-surface' : 'border-line'}{className ? ` ${className}` : ''}"
	onchange={(event) => {
		const input = event.target;
		if (input instanceof HTMLInputElement && input.type === 'file') {
			chosen = [...(input.files ?? [])].map((file) => file.name);
		}
	}}
	ondragover={(event) => {
		event.preventDefault();
		over = true;
	}}
	ondragleave={() => (over = false)}
	ondrop={(event) => {
		event.preventDefault();
		over = false;
		const input = event.currentTarget.querySelector('input[type=file]');
		if (input instanceof HTMLInputElement && event.dataTransfer) {
			input.files = event.dataTransfer.files;
			// Assigning `files` fires nothing, so a caller listening for the
			// choice (a preview) would miss a dropped file.
			input.dispatchEvent(new Event('change', { bubbles: true }));
		}
	}}
>
	{@render children()}
	{#if drawn}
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
