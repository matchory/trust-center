<script lang="ts">
	import ActionLink from '#lib/components/portal/ActionLink.svelte';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';

	// The slim bar at the top edge of an error page a signed-in staff member
	// sees outside the console: the public pages carry no link into it (spec
	// §6.1), so without this the only way back was typing the address. Shown
	// on error pages only, and only from the root layout's `staffEmail`, which
	// `handle` keeps out of every shared cache.
	let { email, locale }: { email: string; locale: string } = $props();
</script>

<div data-testid="staff-bar" class="p-noprint border-b border-line bg-panel-muted">
	<div
		class="mx-auto flex max-w-[1120px] flex-wrap items-center justify-between gap-x-6 gap-y-1 px-8 py-2 p-small"
	>
		<span class="min-w-0 text-ink-muted wrap-anywhere">
			{m.error_staff_signed_in({ email })}
		</span>
		<ActionLink
			href={localizePath('/admin', locale)}
			variant="text"
			data-testid="staff-bar-console"
		>
			{m.error_staff_console()}
		</ActionLink>
	</div>
</div>
