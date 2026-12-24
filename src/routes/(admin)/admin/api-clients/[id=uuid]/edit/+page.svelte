<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import ApiClientEditor from '../../ApiClientEditor.svelte';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

<ApiClientEditor
	title={data.principal.name}
	action="?/update"
	saveLabel={m.admin_save()}
	principal={data.principal}
	coverage={data.coverage}
	labels={data.labels}
	{form}
/>
