<script lang="ts">
	import { controlStatusLabel } from '#lib/admin/words.ts';
	import { CONTROL_STATUSES } from '#lib/content-types.ts';
	import { m } from '#lib/paraglide/messages.js';

	/**
	 * A control's Stand as a segmented control (spec "The editor"): four values,
	 * radios under their labels so it works without JavaScript. Headed as the
	 * list's column is, so the two name it alike. Shared by the editor and the
	 * create page, which must offer the same choice in the same words.
	 */
	let {
		value,
		formId,
		onpick
	}: {
		/** What the form was loaded or last saved with. */
		value: string;
		/** The page form the radios join; they sit in the rail, outside it. */
		formId: string;
		onpick?: (status: string) => void;
	} = $props();
</script>

<fieldset class="grid gap-1.5">
	<legend class="mb-1.5 text-sm font-medium text-ink">
		{m.admin_controls_column_state()}
	</legend>
	<!-- `w-fit`: the group is as wide as its four labels. Stretched to the
	     rail, the border drew an empty band to the right of the last one. -->
	<div class="flex w-fit flex-wrap gap-1 rounded-lg border border-line-strong p-1">
		{#each CONTROL_STATUSES as status (status)}
			<label
				data-testid="control-status-{status}"
				class="cursor-pointer rounded-md px-2.5 py-1 text-sm text-ink-muted hover:bg-panel-muted has-checked:bg-accent has-checked:text-accent-ink has-focus-visible:ring-2 has-focus-visible:ring-accent"
			>
				<input
					type="radio"
					name="status"
					value={status}
					form={formId}
					checked={status === value}
					class="sr-only"
					onchange={() => onpick?.(status)}
				/>
				{controlStatusLabel(status)}
			</label>
		{/each}
	</div>
</fieldset>
