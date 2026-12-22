<script lang="ts">
	import { enhance } from '$app/forms';
	import { confirmed } from '#lib/admin/confirm.ts';
	import Button from '#lib/components/ui/Button.svelte';
	import type { Snippet } from 'svelte';

	/**
	 * An action that loses something (a secret rotated, a credential revoked, a
	 * rule or an endpoint deleted), or that is a claim made in the person's name
	 * (`tone="neutral"`), or that is the page's one main action (`primary`), behind a disclosure that says what is lost or claimed
	 * with the confirming submit inside. A disclosure rather than
	 * `window.confirm`: it works without JavaScript, it is styled like the
	 * console, and the sentence is read where the button is, not in a browser
	 * dialog that names nothing.
	 *
	 * Inside another form, which this cannot nest its own in, `via` names the
	 * form elsewhere on the page that is submitted instead, and what the
	 * confirming button sends with it. That form is enhanced with `confirmed()`.
	 */
	let {
		action,
		label,
		sentence,
		confirmLabel = label,
		testId,
		size = 'md',
		tone = 'danger',
		disabled = false,
		describedBy,
		via,
		accessibleLabel,
		fields
	}: {
		action: string;
		label: string;
		/** What disappears, or stops working, once confirmed. */
		sentence: string;
		confirmLabel?: string;
		/** The disclosure's test id; the confirming submit is `{testId}-confirm`,
		 *  what it says `{testId}-sentence`. */
		testId: string;
		size?: 'sm' | 'md';
		tone?: 'danger' | 'neutral' | 'primary';
		/** Offered but not available yet: drawn as the button it opens from, turned off. */
		disabled?: boolean;
		/** The id of what says why it is disabled. */
		describedBy?: string;
		via?: { form: string; name: string; value: string };
		/** The label's full name, where the row beside it is what completes it. */
		accessibleLabel?: string;
		/** Hidden inputs the action needs, such as the row's id. */
		fields?: Snippet;
	} = $props();

	const SIZE = { sm: 'min-h-8 px-2.5 py-0.5', md: 'min-h-9 px-3.5 py-1' };

	// `danger` is the outlined danger button (A10), so the first press only opens.
	const TONE = {
		danger: 'border-danger bg-panel text-danger hover:bg-danger-surface',
		neutral: 'border-line-strong bg-panel text-ink hover:bg-panel-muted',
		primary: 'border-accent bg-accent text-accent-ink hover:bg-accent-hover'
	};

	const BOX = 'mt-2 grid max-w-prose gap-2 rounded-lg border border-line bg-panel-muted p-3';

	const submit = confirmed();
</script>

{#if disabled}
	<Button
		{size}
		data-testid={testId}
		class="justify-self-start"
		aria-describedby={describedBy}
		disabled
	>
		{label}
	</Button>
{:else}
	<details class="grid gap-2">
		<summary
			data-testid={testId}
			data-confirm={action}
			aria-label={accessibleLabel}
			class="inline-flex w-fit cursor-pointer list-none items-center rounded-lg border text-base font-medium {TONE[
				tone
			]} {SIZE[size]} [&::-webkit-details-marker]:hidden"
		>
			{label}
		</summary>
		{#if via}
			<div class={BOX}>{@render question()}</div>
		{:else}
			<form method="POST" {action} use:enhance={submit} class={BOX}>
				{@render fields?.()}
				{@render question()}
			</form>
		{/if}
	</details>
{/if}

{#snippet question()}
	<p class="text-sm wrap-anywhere" data-testid="{testId}-sentence">{sentence}</p>
	<Button
		variant={tone === 'danger' ? 'danger' : 'primary'}
		{size}
		class="justify-self-start"
		form={via?.form}
		name={via?.name}
		value={via?.value}
		data-testid="{testId}-confirm"
	>
		{confirmLabel}
	</Button>
{/snippet}
