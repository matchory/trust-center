<script lang="ts">
	import ActionLink from '#lib/components/portal/ActionLink.svelte';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';

	// The slim bar at the top edge of every page a signed-in staff member sees
	// outside the console, error pages included: the public pages carry no
	// link into it (spec §6.1), so without this the only way back was typing
	// the address. Only from the root layout's `staffEmail`, which `handle`
	// keeps out of every shared cache.
	let { email, locale }: { email: string; locale: string } = $props();
</script>

<!-- One line at every width: the address gives way (truncated, its whole text
     in the title) before the link does, so on a phone the bar is a slim strip
     above the header rather than two lines of chrome before the page. -->
<div data-testid="staff-bar" class="p-noprint border-b border-line bg-panel-muted">
	<div class="mx-auto flex max-w-[1120px] items-center justify-between gap-x-4 px-8 py-1 p-small">
		<span class="min-w-0 truncate text-ink-muted" title={email}>
			{m.error_staff_signed_in({ email })}
		</span>
		<ActionLink
			href={localizePath('/admin', locale)}
			variant="text"
			class="shrink-0 whitespace-nowrap"
			data-testid="staff-bar-console"
		>
			{m.error_staff_console()}
		</ActionLink>
	</div>
</div>
