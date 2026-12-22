<script lang="ts">
	import ConfirmAction from '#lib/components/admin/ConfirmAction.svelte';

	/**
	 * The rail's last block: delete, behind the console's confirmation, which
	 * says what is lost and asks without JavaScript too.
	 */
	let {
		action = '?/remove',
		label,
		confirmText
	}: {
		action?: string;
		label: string;
		/** States what is removed. */
		confirmText: string;
	} = $props();
</script>

<ConfirmAction {action} {label} sentence={confirmText} testId="delete" />
