<script lang="ts">
	import ChevronDown from '@lucide/svelte/icons/chevron-down';
	import type { HTMLSelectAttributes } from 'svelte/elements';
	import { getFieldDescription } from './field-context';

	let {
		invalid = false,
		class: className = '',
		children,
		...rest
	}: HTMLSelectAttributes & { invalid?: boolean; children: import('svelte').Snippet } = $props();

	const description = getFieldDescription();

	let multiple = $derived(Boolean(rest.multiple));
</script>

{#snippet field()}
	<select
		{...rest}
		aria-describedby={rest['aria-describedby'] ?? description?.describedBy}
		aria-invalid={invalid || undefined}
		class="w-full rounded-lg border bg-panel px-3 text-base text-ink disabled:bg-panel-muted disabled:text-ink-faint {multiple
			? 'py-1'
			: 'h-9 appearance-none pr-8'} {invalid ? 'border-danger' : 'border-line-strong'}{className
			? ` ${className}`
			: ''}"
	>
		{@render children()}
	</select>
{/snippet}

{#if multiple}
	{@render field()}
{:else}
	<span class="relative inline-grid max-w-full min-w-0">
		{@render field()}
		<ChevronDown
			size={16}
			aria-hidden="true"
			class="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-ink-muted"
		/>
	</span>
{/if}
