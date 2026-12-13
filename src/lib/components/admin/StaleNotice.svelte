<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';

	/**
	 * An editor's refusal because the record changed since the page loaded: a
	 * person's edit, or their agent's, landed first. Every editor says it alike.
	 */
	let { form }: { form?: { message?: string } | null } = $props();
</script>

{#if form?.message === 'stale'}
	<p role="alert" data-testid="stale-edit" class="mb-4 text-sm text-danger">
		{m.admin_error_stale()}
	</p>
{/if}
