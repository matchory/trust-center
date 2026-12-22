<script lang="ts">
	let {
		legend,
		legendHidden = false,
		name,
		options,
		value,
		formId,
		testIdPrefix,
		onpick
	}: {
		legend: string;
		legendHidden?: boolean;
		name: string;
		options: readonly { value: string; label: string }[];
		value: string;
		formId?: string;
		testIdPrefix: string;
		onpick?: (value: string) => void;
	} = $props();

	// As in `Input`: a reload that brings the same value must not undo a pick.
	const saved = $derived(value);
	let picked = $derived(saved);
</script>

<fieldset class="grid gap-1.5">
	<legend class={legendHidden ? 'sr-only' : 'mb-1.5 text-sm font-medium text-ink'}>{legend}</legend>
	<div class="flex w-fit flex-wrap gap-1 rounded-lg border border-line-strong p-1">
		{#each options as option (option.value)}
			<label
				data-testid="{testIdPrefix}-{option.value}"
				class="cursor-pointer rounded-md px-2.5 py-1 text-sm text-ink-muted hover:bg-panel-muted has-checked:bg-accent has-checked:text-accent-ink has-focus-visible:ring-2 has-focus-visible:ring-accent"
			>
				<input
					type="radio"
					{name}
					value={option.value}
					form={formId}
					bind:group={picked}
					defaultChecked={option.value === saved}
					class="sr-only"
					onchange={() => onpick?.(option.value)}
				/>
				{option.label}
			</label>
		{/each}
	</div>
</fieldset>
