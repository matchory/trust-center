<script lang="ts">
	import Button from '#lib/components/ui/Button.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import { staffRoleLabel } from '#lib/admin/words.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

<svelte:head>
	{#if form?.location}
		<meta http-equiv="refresh" content="0;url={form.location}" />
	{/if}
</svelte:head>

<!-- Led by the client's host, never its self-declared name (operations spec
     §Identity and OAuth): the host is the one thing about a client its
     operator cannot choose freely. -->
<div class="mx-auto max-w-lg py-10">
	<Panel>
		{#if form?.location}
			<p class="text-sm" data-testid="consent-returning">
				{m.admin_oauth_consent_returning({ host: data.clientHost })}
				<a href={form.location} class="text-accent underline underline-offset-4">
					{m.admin_oauth_consent_continue()}
				</a>
			</p>
		{:else}
			<h1 class="mb-3 text-lg font-semibold" data-testid="consent-heading">
				{m.admin_oauth_consent_heading({ host: data.clientHost })}
			</h1>
			{#if data.clientName}
				<p class="mb-3 text-sm text-ink-muted" data-testid="consent-client-name">
					{m.admin_oauth_consent_name({ name: data.clientName })}
				</p>
			{/if}
			<p class="mb-3 text-sm" data-testid="consent-resource">
				{data.resource === 'api'
					? m.admin_oauth_consent_resource_api()
					: m.admin_oauth_consent_resource_mcp()}
			</p>
			<p class="mb-6 text-sm" data-testid="consent-body">
				{m.admin_oauth_consent_body({ role: staffRoleLabel(data.role), days: data.signInDays })}
			</p>

			<!-- Native POSTs, not enhanced: each answer is a redirect to the client. -->
			<div class="flex gap-3">
				<form method="POST" action="?{data.request}&/approve">
					<input type="hidden" name="request" value={data.request} />
					<input type="hidden" name="token" value={data.token} />
					<Button variant="primary" data-testid="consent-approve">
						{m.admin_oauth_consent_approve()}
					</Button>
				</form>
				<form method="POST" action="?{data.request}&/deny">
					<input type="hidden" name="request" value={data.request} />
					<input type="hidden" name="token" value={data.token} />
					<Button data-testid="consent-deny">{m.admin_oauth_consent_deny()}</Button>
				</form>
			</div>
		{/if}
	</Panel>
</div>
