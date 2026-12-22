<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';

	let { enabled }: { enabled: boolean } = $props();
</script>

{#if !enabled}
	<p
		data-testid="integrations-egress-off"
		class="mb-6 rounded-md border border-warn bg-warn-surface p-3 text-sm text-warn"
	>
		{m.admin_integrations_egress_off()}
	</p>
{/if}
