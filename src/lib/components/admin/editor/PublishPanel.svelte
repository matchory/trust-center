<script lang="ts">
	import { enhance } from '$app/forms';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import Button from '#lib/components/ui/Button.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import { m } from '#lib/paraglide/messages.js';

	/**
	 * The rail's first panel: what state the item is in and what a save does to
	 * it, then the one action that changes the state. Its own form, posted at
	 * once, never part of the save bar's save.
	 */
	let {
		sentence,
		action = '?/setPublished',
		publishing,
		disabled = false,
		expectedUpdatedAt = null
	}: {
		sentence: string;
		action?: string;
		/** True when the button publishes, false when it withdraws. */
		publishing: boolean;
		/**
		 * While the form has unsaved changes: publishing would put the saved
		 * version live, not the one on screen.
		 */
		disabled?: boolean;
		/** The version the page loaded, refused as stale if it has moved since. */
		expectedUpdatedAt?: string | null;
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
			<!-- Filled only when it is the screen's one main action: while the save
			     bar shows, its save is (A10, one filled button per screen). -->
			<Button
				variant={publishing && !disabled ? 'primary' : 'secondary'}
				{disabled}
				aria-describedby={disabled ? hintId : undefined}
				data-testid="publish-toggle"
				class="justify-self-start"
			>
				{publishing ? m.admin_publish() : m.admin_document_unpublish()}
			</Button>
			{#if disabled}
				<p id={hintId} class="text-ink-muted">{m.admin_publish_save_first()}</p>
			{/if}
		</form>
	</div>
</Panel>
