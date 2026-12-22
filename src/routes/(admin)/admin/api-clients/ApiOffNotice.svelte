<script lang="ts">
	import Notice from '#lib/components/ui/Notice.svelte';
	import { m } from '#lib/paraglide/messages.js';

	let { enabled }: { enabled: boolean } = $props();
</script>

{#if !enabled}
	<div class="mb-6 max-w-prose">
		<Notice
			tone="warn"
			title={m.admin_api_clients_api_off_title()}
			data-testid="api-clients-api-off"
		>
			{m.admin_api_clients_api_off()}
		</Notice>
	</div>
{/if}
