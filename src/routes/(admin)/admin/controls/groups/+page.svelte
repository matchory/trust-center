<script lang="ts">
	import CategoryList from '#lib/components/admin/CategoryList.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

<CategoryList
	title={m.admin_control_groups()}
	path="/admin/controls/groups"
	rows={data.groups}
	locale={data.locale}
	locales={data.locales}
	defaultLocale={data.defaultLocale}
	creating={data.creating}
	{form}
	testId="group"
	createTitle={m.admin_control_group_new()}
	placeholder={m.admin_placeholder_control_group_name()}
	description
	held={(count) => m.admin_control_group_held({ count })}
	empty={{
		testId: 'control-groups-empty',
		title: m.admin_control_groups_empty_title(),
		message: m.admin_control_groups_empty_message(),
		action: m.admin_control_group_new()
	}}
/>
