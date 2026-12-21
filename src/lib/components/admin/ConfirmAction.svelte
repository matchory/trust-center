<script lang="ts">
	import { enhance } from '$app/forms';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import Button from '#lib/components/ui/Button.svelte';
	import type { Snippet } from 'svelte';

	/**
	 * An action that loses something (a secret rotated, a credential revoked, a
	 * rule or an endpoint deleted), behind a disclosure that says what is lost
	 * with the confirming submit inside. A disclosure rather than
	 * `window.confirm`: it works without JavaScript, it is styled like the
	 * console, and the sentence is read where the button is, not in a browser
	 * dialog that names nothing.
	 */
	let {
		action,
		label,
		sentence,
		confirmLabel = label,
		testId,
		size = 'md',
		fields
	}: {
		action: string;
		label: string;
		/** What disappears, or stops working, once confirmed. */
		sentence: string;
		confirmLabel?: string;
		/** The disclosure's test id; the confirming submit is `{testId}-confirm`. */
		testId: string;
		size?: 'sm' | 'md';
		/** Hidden inputs the action needs, such as the row's id. */
		fields?: Snippet;
	} = $props();

	const SIZE = { sm: 'min-h-8 px-2.5 py-0.5', md: 'min-h-9 px-3.5 py-1' };
</script>

<details class="grid gap-2">
	<!-- Drawn as the outlined danger button (A10), so the first press only opens. -->
	<summary
		data-testid={testId}
		class="inline-flex cursor-pointer list-none items-center rounded-lg border border-danger bg-panel text-base font-medium text-danger hover:bg-danger-surface {SIZE[
			size
		]} [&::-webkit-details-marker]:hidden"
	>
		{label}
	</summary>
	<form
		method="POST"
		{action}
		use:enhance={guardSubmit}
		class="mt-2 grid max-w-prose gap-2 rounded-lg border border-line bg-panel-muted p-3"
	>
		{@render fields?.()}
		<p class="text-sm">{sentence}</p>
		<Button variant="danger" {size} class="justify-self-start" data-testid="{testId}-confirm">
			{confirmLabel}
		</Button>
	</form>
</details>
