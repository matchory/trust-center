<script lang="ts">
	import { enhance } from '$app/forms';
	import { tick } from 'svelte';
	import { announcer } from '#lib/admin/announcer.svelte.ts';
	import { guarded } from '#lib/admin/submit-guard.svelte.ts';
	import Button from '#lib/components/ui/Button.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import type { Snippet } from 'svelte';

	/**
	 * An action that loses something (a secret rotated, a credential revoked, a
	 * rule or an endpoint deleted), or that is a claim made in the person's name
	 * (`tone="neutral"`), or that is the page's one main action (`primary`), behind a disclosure that says what is lost or claimed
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
		disabled = false,
		describedBy,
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

	// Closed again once the action has gone through, so a disclosure that stays
	// on the page (a key rotated, a row still listed) does not sit open asking
	// to confirm what is already done. A refusal leaves it open beside its reason.
	let open = $state(false);
	let summary = $state<HTMLElement>();

	const submit = guarded(() => async ({ result, update }) => {
		// Read before the reload, which may take this row and change its label.
		const said = m.admin_confirm_done({ action: label });
		const alike = [...document.querySelectorAll<HTMLElement>('summary[data-confirm]')].filter(
			(other) => other.dataset.confirm === action
		);
		const at = alike.findIndex((other) => other === summary);

		await update();
		if (result.type !== 'success' && result.type !== 'redirect') return;
		open = false;
		announcer.say(said);
		// A redirect's new page places focus itself.
		if (result.type === 'redirect') return;

		// The confirming button is hidden or gone, and SvelteKit has put focus on
		// the page's body. Back to where the person was; where the row went, to
		// the one that took its place, the one before it, or the page's heading.
		await tick();
		const next = [summary, ...alike.slice(at + 1), ...alike.slice(0, at).reverse()].find(
			(candidate) => candidate?.isConnected
		);
		if (next) return next.focus();
		const heading = document.querySelector<HTMLElement>('main h1');
		if (!heading) return;
		heading.tabIndex = -1;
		heading.focus({ preventScroll: true });
	});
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
	<details class="grid gap-2" bind:open>
		<summary
			bind:this={summary}
			data-testid={testId}
			data-confirm={action}
			class="inline-flex w-fit cursor-pointer list-none items-center rounded-lg border text-base font-medium {TONE[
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
			<p class="text-sm wrap-anywhere" data-testid="{testId}-sentence">{sentence}</p>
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
{/if}
