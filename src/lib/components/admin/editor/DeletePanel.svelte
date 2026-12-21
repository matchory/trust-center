<script lang="ts">
	import { enhance } from '$app/forms';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import Button from '#lib/components/ui/Button.svelte';

	/** The rail's last block: delete, outlined until pressed (A10), behind a confirmation. */
	let {
		action = '?/remove',
		label,
		confirmText
	}: {
		action?: string;
		label: string;
		/** States what is removed; the dialog is the only place it is read. */
		confirmText: string;
	} = $props();
</script>

<form method="POST" {action} use:enhance={guardSubmit}>
	<Button
		variant="danger"
		data-testid="delete"
		onclick={(event) => {
			if (!confirm(confirmText)) event.preventDefault();
		}}
	>
		{label}
	</Button>
</form>
