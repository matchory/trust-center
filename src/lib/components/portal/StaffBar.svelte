<script lang="ts">
	import ActionLink from '#lib/components/portal/ActionLink.svelte';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';

	let { email, locale }: { email: string; locale: string } = $props();
</script>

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
