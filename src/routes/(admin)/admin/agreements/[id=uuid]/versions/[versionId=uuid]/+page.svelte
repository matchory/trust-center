<script lang="ts">
	import type { PageProps } from './$types';
	import VersionEditor from './VersionEditor.svelte';

	let { data, form }: PageProps = $props();
</script>

<!-- "New version from this one" and Back lead from one version to another on this same route. -->
{#key data.version.id}
	<VersionEditor {data} {form} />
{/key}
