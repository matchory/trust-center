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
		blocked = null,
		expectedUpdatedAt = null,
		label = null,
		note = null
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
		/**
		 * Why the action cannot happen at all, said in place of the button's
		 * usual hint: a publish with no room left (posture's six places). The
		 * operation refuses it too; this only says so before the click.
		 */
		blocked?: string | null;
		/** The version the page loaded, refused as stale if it has moved since. */
		expectedUpdatedAt?: string | null;
		/**
		 * The button's words where "Publish" or "Withdraw" would not say what it
		 * does: an update's publish puts it out now, and taking back a scheduled
		 * one cancels a date rather than withdrawing anything shown.
		 */
		label?: string | null;
		/**
		 * What the action does beyond what its label says, read before the
		 * click: taking a document down also ends what its grants open.
		 */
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
			<!-- Filled only when it is the screen's one main action: while the save
			     bar shows, its save is (A10, one filled button per screen). -->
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
