<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import ApiClientEditor from '../ApiClientEditor.svelte';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

<ApiClientEditor
	title={m.admin_new_api_client_title()}
	action="?/create"
	saveLabel={m.admin_create()}
	coverage={data.coverage}
	labels={data.labels}
	{form}
/>
