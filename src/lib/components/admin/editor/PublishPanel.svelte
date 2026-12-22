<script lang="ts">
	import { enhance } from '$app/forms';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import ConfirmAction from '#lib/components/admin/ConfirmAction.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import { m } from '#lib/paraglide/messages.js';

	let {
		sentence,
		action = '?/setPublished',
		publishing,
		disabled = false,
		blocked = null,
		expectedUpdatedAt = null,
		label = null,
		note = null,
		question = null
	}: {
		sentence: string;
		action?: string;
		publishing: boolean;
		disabled?: boolean;
		blocked?: string | null;
		expectedUpdatedAt?: string | null;
		label?: string | null;
		note?: string | null;
		/** Asked before the button acts. */
		question?: string | null;
	} = $props();

	const hintId = $props.id();
	const text = $derived(label ?? (publishing ? m.admin_publish() : m.admin_withdraw()));
</script>

<Panel title={m.admin_rail_publishing()}>
	<div class="grid gap-3 text-sm">
		<p data-testid="publish-sentence">{sentence}</p>

		{#if question && !disabled && !blocked}
			<ConfirmAction
				{action}
				label={text}
				sentence={question}
				testId="publish-toggle"
				tone={publishing ? 'primary' : 'neutral'}
				fields={values}
			/>
		{:else}
			<form method="POST" {action} use:enhance={guardSubmit} class="grid gap-2">
				{@render values()}
				<Button
					variant={publishing && !disabled && !blocked ? 'primary' : 'secondary'}
					disabled={disabled || !!blocked}
					aria-describedby={disabled || blocked ? hintId : undefined}
					data-testid="publish-toggle"
					class="justify-self-start"
				>
					{text}
				</Button>
				{#if blocked}
					<p id={hintId} data-testid="publish-blocked" class="text-ink-muted">{blocked}</p>
				{:else if disabled}
					<p id={hintId} class="text-ink-muted">{m.admin_publish_save_first()}</p>
				{:else if note}
					<p data-testid="publish-note" class="text-ink-muted">{note}</p>
				{/if}
			</form>
		{/if}
	</div>
</Panel>

{#snippet values()}
	{#if expectedUpdatedAt}
		<input type="hidden" name="expectedUpdatedAt" value={expectedUpdatedAt} />
	{/if}
	<input type="hidden" name="published" value={publishing ? 'true' : 'false'} />
{/snippet}
