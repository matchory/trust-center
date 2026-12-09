<script lang="ts">
	import { Ellipsis } from '@lucide/svelte';
	import { m } from '#lib/paraglide/messages.js';

	let { testId, children }: { testId: string; children: import('svelte').Snippet } = $props();
</script>

<!-- A4's `…` row menu. A `<details>`, like `DataTable`'s row disclosure, so it
     opens with Enter or Space and without JavaScript; its items are ordinary
     links and form buttons, reachable by Tab once it is open. -->
<details data-testid={testId} class="relative inline-block">
	<summary
		class="grid size-8 cursor-pointer list-none place-items-center rounded-lg text-ink-muted
			hover:bg-panel-muted hover:text-ink [&::-webkit-details-marker]:hidden"
	>
		<Ellipsis size={16} aria-hidden="true" />
		<span class="sr-only">{m.admin_row_actions()}</span>
	</summary>
	<div
		class="absolute right-0 z-10 mt-1 grid min-w-44 gap-0.5 rounded-lg border border-line bg-panel
			p-1 text-left shadow-sm [&>*]:rounded-md [&>*]:px-3 [&>*]:py-2
			[&>*:hover]:bg-panel-muted"
	>
		{@render children()}
	</div>
</details>
