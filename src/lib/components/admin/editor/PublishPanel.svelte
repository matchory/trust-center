<script lang="ts">
	import { enhance } from '$app/forms';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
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
		note = null
	}: {
		sentence: string;
		action?: string;
		publishing: boolean;
		disabled?: boolean;
		blocked?: string | null;
		expectedUpdatedAt?: string | null;
		label?: string | null;
		note?: string | null;
	} = $props();

	const hintId = $props.id();
</script>

<Panel title={m.admin_rail_publishing()}>
	<div class="grid gap-3 text-sm">
		<p data-testid="publish-sentence">{sentence}</p>

		<form method="POST" {action} use:enhance={guardSubmit} class="grid gap-2">
			{#if expectedUpdatedAt}
				<input type="hidden" name="expectedUpdatedAt" value={expectedUpdatedAt} />
			{/if}
			<input type="hidden" name="published" value={publishing ? 'true' : 'false'} />
			<Button
				variant={publishing && !disabled && !blocked ? 'primary' : 'secondary'}
				disabled={disabled || !!blocked}
				aria-describedby={disabled || blocked ? hintId : undefined}
				data-testid="publish-toggle"
				class="justify-self-start"
			>
				{label ?? (publishing ? m.admin_publish() : m.admin_withdraw())}
			</Button>
			{#if blocked}
				<p id={hintId} data-testid="publish-blocked" class="text-ink-muted">{blocked}</p>
			{:else if disabled}
				<p id={hintId} class="text-ink-muted">{m.admin_publish_save_first()}</p>
			{:else if note}
				<p data-testid="publish-note" class="text-ink-muted">{note}</p>
			{/if}
		</form>
	</div>
</Panel>
