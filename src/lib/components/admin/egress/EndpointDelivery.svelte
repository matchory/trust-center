<script lang="ts">
	import { enhance } from '$app/forms';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import { endpointDisabledReason } from '#lib/admin/words.ts';
	import Button from '#lib/components/ui/Button.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import { m } from '#lib/paraglide/messages.js';

	let { enabled, disabledReason }: { enabled: boolean; disabledReason: string | null } = $props();
</script>

<div class="mb-8 grid max-w-2xl gap-3">
	<Panel title={m.admin_integrations_delivery()}>
		<div class="grid gap-3">
			{#if enabled}
				<form method="POST" action="?/disable" use:enhance={guardSubmit} class="grid gap-2">
					<Field label={m.admin_integrations_disable_reason()}>
						<Input data-testid="endpoint-disable-reason" name="reason" />
					</Field>
					<Button data-testid="endpoint-disable" class="justify-self-start">
						{m.admin_integrations_disable()}
					</Button>
				</form>
			{:else}
				{#if disabledReason}
					<p data-testid="endpoint-disabled-reason" class="text-sm text-danger">
						{endpointDisabledReason(disabledReason)}
					</p>
				{/if}

				<form
					method="POST"
					action="?/enable"
					use:enhance={guardSubmit}
					class="flex flex-wrap gap-3"
				>
					<input type="hidden" name="skipBacklog" value="true" />
					<Button variant="primary" data-testid="endpoint-enable-skip">
						{m.admin_integrations_enable_skip()}
					</Button>
				</form>
				<form method="POST" action="?/enable" use:enhance={guardSubmit}>
					<Button data-testid="endpoint-enable-catch-up">
						{m.admin_integrations_enable_catch_up()}
					</Button>
				</form>
			{/if}
		</div>
	</Panel>
</div>
