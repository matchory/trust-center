<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';

	let { form }: { form?: { message?: string } | null } = $props();
</script>

{#if form?.message === 'stale'}
	<p role="alert" data-testid="stale-edit" class="mb-4 text-sm text-danger">
		{m.admin_error_stale()}
	</p>
{/if}
