<script lang="ts">
	import { enhance } from '$app/forms';
	import { confirmed } from '#lib/admin/confirm.ts';
	import Button from '#lib/components/ui/Button.svelte';
	import type { Snippet } from 'svelte';

	/** Inside another form, `via` names a form elsewhere on the page, enhanced with `confirmed()`. */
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
		overlay = false,
		native = false,
		fields
	}: {
		action: string;
		label: string;
		sentence: string;
		confirmLabel?: string;
		testId: string;
		size?: 'sm' | 'md';
		tone?: 'danger' | 'neutral' | 'primary';
		disabled?: boolean;
		describedBy?: string;
		via?: { form: string; name: string; value: string };
		accessibleLabel?: string;
		/** Laid over the page from the button's right edge, so that what is beside it stays in place. */
		overlay?: boolean;
		/** A plain POST, for an answer that holds a one-shot secret. */
		native?: boolean;
		fields?: Snippet;
	} = $props();

	const SIZE = { sm: 'min-h-8 px-2.5 py-0.5', md: 'min-h-9 px-3.5 py-1' };

	const TONE = {
		danger: 'border-danger bg-panel text-danger hover:bg-danger-surface',
		neutral: 'border-line-strong bg-panel text-ink hover:bg-panel-muted',
		primary: 'border-accent bg-accent text-accent-ink hover:bg-accent-hover'
	};

	const BOX = 'mt-2 grid max-w-prose gap-2 rounded-lg border border-line bg-panel-muted p-3';
	const OVERLAY = 'sm:absolute sm:right-0 sm:z-10 sm:w-80 sm:shadow-lg';
	const box = $derived(overlay ? `${BOX} ${OVERLAY}` : BOX);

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
	<details class="grid gap-2 {overlay ? 'sm:relative' : ''}">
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
			<div class={box}>{@render question()}</div>
		{:else if native}
			<form method="POST" {action} class={box}>
				{@render question()}
			</form>
		{:else}
			<form method="POST" {action} use:enhance={submit} class={box}>
				{@render question()}
			</form>
		{/if}
	</details>
{/if}

{#snippet question()}
	<p class="text-sm wrap-anywhere" data-testid="{testId}-sentence">{sentence}</p>
	{#if !via}{@render fields?.()}{/if}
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
