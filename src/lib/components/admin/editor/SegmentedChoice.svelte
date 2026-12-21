<script lang="ts">
	/**
	 * A short enumeration as a segmented control (spec "The editor": short
	 * enumerations are segmented, long ones selects). Radios under their
	 * labels, so it works without JavaScript and joins the page form wherever
	 * it sits, by `formId`.
	 */
	let {
		legend,
		name,
		options,
		value,
		formId,
		testIdPrefix,
		onpick
	}: {
		legend: string;
		name: string;
		options: readonly { value: string; label: string }[];
		/** What the form was loaded or last saved with. */
		value: string;
		/** The page form the radios join, for a group outside it (the rail). */
		formId?: string;
		testIdPrefix: string;
		onpick?: (value: string) => void;
	} = $props();
</script>

<fieldset class="grid gap-1.5">
	<legend class="mb-1.5 text-sm font-medium text-ink">{legend}</legend>
	<!-- `w-fit`: the group is as wide as its labels. Stretched to its
	     container, the border drew an empty band to the right of the last one. -->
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
					checked={option.value === value}
					class="sr-only"
					onchange={() => onpick?.(option.value)}
				/>
				{option.label}
			</label>
		{/each}
	</div>
</fieldset>
