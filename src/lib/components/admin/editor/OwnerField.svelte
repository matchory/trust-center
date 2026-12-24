<script lang="ts">
	import Field from '#lib/components/ui/Field.svelte';
	import Select from '#lib/components/ui/Select.svelte';
	import { m } from '#lib/paraglide/messages.js';

	let {
		owners,
		value,
		formId,
		testId,
		hint = null,
		refused
	}: {
		owners: readonly { id: string; name: string }[];
		value: string | null;
		formId: string;
		testId: string;
		hint?: string | null;
		refused: boolean;
	} = $props();
</script>

<Field label={m.admin_owner()} {hint} error={refused ? m.admin_error_missing_owner() : null}>
	<Select data-testid={testId} name="ownerStaffId" form={formId} class="w-full">
		<option value="" selected={value === null}>{m.admin_no_owner()}</option>
		{#each owners as owner (owner.id)}
			<option value={owner.id} selected={owner.id === value}>{owner.name}</option>
		{/each}
	</Select>
</Field>
