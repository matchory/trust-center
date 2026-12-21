<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';

	/**
	 * The way out of the console, in the one place the endpoint is written.
	 *
	 * Two of these render, never at once: the sidebar's pinned footer at `lg`
	 * and above, and the top bar below it, where A9 puts the operator so the
	 * reflowed sidebar does not spend a third full-width row on something that
	 * is not navigation. The test ids differ so `admin-primitives.spec.ts` can
	 * assert exactly one of them at each width.
	 *
	 * A real form rather than a link: signing out revokes the session
	 * server-side, and a GET that changes state is one a prefetch can fire.
	 */
	let { testId, class: className = '' }: { testId: string; class?: string } = $props();
</script>

<form method="POST" action="/auth/sso/logout" class={className}>
	<button
		data-testid={testId}
		type="submit"
		class="text-sm text-ink-muted underline underline-offset-4 hover:text-ink"
	>
		{m.admin_sign_out()}
	</button>
</form>
