<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';

	let { field }: { field: string | null | undefined } = $props();

	const MESSAGES: Record<string, () => string> = {
		name: m.admin_integrations_error_name,
		url: m.admin_integrations_error_url,
		patterns: m.admin_integrations_error_patterns,
		format: m.admin_integrations_error_format,
		restored: m.admin_integrations_error_restored
	};

	const message = $derived(field ? (MESSAGES[field] ?? null) : null);
</script>

{#if message}
	<p
		data-testid="endpoint-error"
		class="rounded-md border border-danger bg-danger-surface p-3 text-sm text-danger"
	>
		{message()}
	</p>
{/if}
