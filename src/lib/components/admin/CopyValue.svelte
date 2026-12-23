<script lang="ts">
	import CopyButton from './CopyButton.svelte';

	let {
		value,
		class: className = '',
		'data-testid': testId
	}: { value: string; class?: string; 'data-testid': string } = $props();
</script>

<span class="flex flex-wrap items-center gap-3">
	<code data-testid={testId} class="min-w-0 font-mono wrap-anywhere {className}">{value}</code>
	<CopyButton text={value} data-testid="{testId}-copy" />
</span>
