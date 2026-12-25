<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';

	let { stopped }: { stopped: boolean } = $props();
</script>

{#if stopped}
	<p
		data-testid="events-stopped"
		class="mb-6 rounded-md border border-danger bg-danger-surface p-3 text-sm text-danger"
	>
		{m.admin_events_stopped_notice({ command: 'tools/rebuild-activity-ids.js' })}
	</p>
{/if}
