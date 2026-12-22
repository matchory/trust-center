<script lang="ts">
	import { controlStatusLabel } from '#lib/admin/words.ts';
	import { CONTROL_STATUSES } from '#lib/content-types.ts';
	import { m } from '#lib/paraglide/messages.js';
	import SegmentedChoice from './SegmentedChoice.svelte';

	let {
		value,
		formId,
		onpick
	}: {
		value: string;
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
