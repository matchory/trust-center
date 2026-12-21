<script lang="ts">
	import { controlStatusLabel } from '#lib/admin/words.ts';
	import { CONTROL_STATUSES } from '#lib/content-types.ts';
	import { m } from '#lib/paraglide/messages.js';
	import SegmentedChoice from './SegmentedChoice.svelte';

	/**
	 * A control's Stand as a segmented control (spec "The editor"): four values.
	 * Headed as the list's column is, so the two name it alike. Shared by the
	 * editor and the create page, which must offer the same choice in the same
	 * words.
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

<SegmentedChoice
	legend={m.admin_controls_column_state()}
	name="status"
	options={CONTROL_STATUSES.map((status) => ({ value: status, label: controlStatusLabel(status) }))}
	{value}
	{formId}
	testIdPrefix="control-status"
	{onpick}
/>
