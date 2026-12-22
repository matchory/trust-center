<script lang="ts">
	import ConfirmAction from '#lib/components/admin/ConfirmAction.svelte';

	let {
		action = '?/remove',
		label,
		confirmText
	}: {
		action?: string;
		label: string;
		confirmText: string;
	} = $props();
</script>

<ConfirmAction {action} {label} sentence={confirmText} testId="delete" />
