<script lang="ts">
	import { enhance } from '$app/forms';
	import { guarded } from '#lib/admin/submit-guard.svelte.ts';
	import Button from '#lib/components/ui/Button.svelte';
	import type { Snippet } from 'svelte';

	/**
	 * An action that loses something (a secret rotated, a credential revoked, a
	 * rule or an endpoint deleted), or that is a claim made in the person's name
	 * (`tone="neutral"`), behind a disclosure that says what is lost or claimed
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
		tone = 'danger',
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
		tone?: 'danger' | 'neutral';
		/** Hidden inputs the action needs, such as the row's id. */
		fields?: Snippet;
	} = $props();

	const SIZE = { sm: 'min-h-8 px-2.5 py-0.5', md: 'min-h-9 px-3.5 py-1' };

	// `danger` is the outlined danger button (A10), so the first press only opens.
	const TONE = {
		danger: 'border-danger text-danger hover:bg-danger-surface',
		neutral: 'border-line-strong text-ink hover:bg-panel-muted'
	};

	// Closed again once the action has gone through, so a disclosure that stays
	// on the page (a key rotated, a row still listed) does not sit open asking
	// to confirm what is already done. A refusal leaves it open beside its reason.
	let open = $state(false);
	const submit = guarded(() => async ({ result, update }) => {
		await update();
		if (result.type === 'success' || result.type === 'redirect') open = false;
	});
</script>

<details class="grid gap-2" bind:open>
	<summary
		data-testid={testId}
		class="inline-flex cursor-pointer list-none items-center rounded-lg border bg-panel text-base font-medium {TONE[
			tone
		]} {SIZE[size]} [&::-webkit-details-marker]:hidden"
	>
		{label}
	</summary>
	<form
		method="POST"
		{action}
		use:enhance={submit}
		class="mt-2 grid max-w-prose gap-2 rounded-lg border border-line bg-panel-muted p-3"
	>
		{@render fields?.()}
		<p class="text-sm">{sentence}</p>
		<Button
			variant={tone === 'danger' ? 'danger' : 'primary'}
			{size}
			class="justify-self-start"
			data-testid="{testId}-confirm"
		>
			{confirmLabel}
		</Button>
	</form>
</details>
