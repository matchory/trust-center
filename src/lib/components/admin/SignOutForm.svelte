<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';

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
