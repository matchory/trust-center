<script lang="ts">
	import { ChevronDown } from '@lucide/svelte';
	import type { HTMLSelectAttributes } from 'svelte/elements';
	import { getFieldDescription } from './field-context';

	let {
		invalid = false,
		class: className = '',
		children,
		...rest
	}: HTMLSelectAttributes & { invalid?: boolean; children: import('svelte').Snippet } = $props();

	const description = getFieldDescription();

	/**
	 * The native arrow is drawn differently by each engine, and padding moves it
	 * differently too, so no one right padding gives it room in all three. The
	 * arrow is ours instead — `appearance-none` and a chevron over the padding
	 * it reserves — and looks the same everywhere. A list box (`multiple`) has
	 * no arrow and keeps its native look; it also keeps its own height, which
	 * the fixed `h-9` of a dropdown cut to one row.
	 */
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
	<!-- `inline-grid`, so the wrapper sits in a layout as the select alone did:
	     inline-level in a flow, stretched as a grid or flex column's item. Never
	     wider than its place (`max-w-full` here, `w-full` on the select, whose
	     options then stop counting towards the least width it asks for): its longest
	     option is as long as a document's title, and it pushed the editor's
	     writing area under the rail. -->
	<span class="relative inline-grid max-w-full min-w-0">
		{@render field()}
		<ChevronDown
			size={16}
			aria-hidden="true"
			class="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-ink-muted"
		/>
	</span>
{/if}
