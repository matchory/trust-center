<script lang="ts">
	import ArrowLeftRight from '@lucide/svelte/icons/arrow-left-right';
	import ShieldCheck from '@lucide/svelte/icons/shield-check';
	import Button from '#lib/components/ui/Button.svelte';
	import Notice from '#lib/components/ui/Notice.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import { staffRoleLabel } from '#lib/admin/words.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const MARK = '\u0000';
	let heading = $derived(
		(data.hasOrganizationName
			? m.admin_oauth_consent_heading_organization({
					name: MARK,
					organization: data.branding.organizationName
				})
			: m.admin_oauth_consent_heading({ name: MARK })
		).split(MARK)
	);
	let destination = $derived(m.admin_oauth_consent_destination({ host: MARK }).split(MARK));
</script>

<svelte:head>
	{#if form?.location}
		<meta http-equiv="refresh" content="0;url={form.location}" />
	{/if}
</svelte:head>

<!-- The client chooses its own name; the redirect and its address, which it cannot choose, must stay
     visible in full. -->
<div class="mx-auto max-w-lg py-10">
	<Panel>
		{#if form?.location}
			<p class="text-sm" data-testid="consent-returning">
				{m.admin_oauth_consent_returning({ host: data.redirectHost })}
				<a href={form.location} class="text-accent underline underline-offset-4">
					{m.admin_oauth_consent_continue()}
				</a>
			</p>
		{:else}
			<div class="mb-5 flex items-center justify-center gap-3" aria-hidden="true">
				<span
					class="grid size-12 place-items-center rounded-xl bg-accent-surface text-xl font-semibold text-accent"
					data-testid="consent-client-tile"
				>
					{Array.from(data.clientName)[0]?.toUpperCase()}
				</span>
				<ArrowLeftRight size={18} class="text-ink-muted" />
				{#if data.branding.logoUrl}
					<img src={data.branding.logoUrl} alt="" class="size-12 rounded-xl object-contain" />
				{:else}
					<span class="grid size-12 place-items-center rounded-xl bg-accent text-accent-ink">
						<ShieldCheck size={22} />
					</span>
				{/if}
			</div>

			<h1 class="mb-1 text-center text-lg font-semibold" data-testid="consent-heading">
				{heading[0]}<bdi data-testid="consent-client-name">{data.clientName}</bdi>{heading[1]}
			</h1>
			{#if data.homepage}
				<p class="mb-5 text-center text-sm">
					<a
						href={data.homepage}
						target="_blank"
						rel="noopener noreferrer nofollow"
						class="text-accent underline underline-offset-4"
						data-testid="consent-homepage"
					>
						{m.admin_oauth_consent_homepage({ host: new URL(data.homepage).host })}
					</a>
				</p>
			{:else}
				<div class="mb-5"></div>
			{/if}

			<p class="mb-3 text-sm" data-testid="consent-resource">
				{data.resource === 'api'
					? m.admin_oauth_consent_resource_api()
					: m.admin_oauth_consent_resource_mcp()}
			</p>
			<p class="mb-6 text-sm" data-testid="consent-body">
				{m.admin_oauth_consent_body({ role: staffRoleLabel(data.role), days: data.signInDays })}
			</p>

			{#if data.blocked || form?.blocked}
				<Notice
					tone="warn"
					title={m.admin_oauth_consent_blocked_title()}
					class="mb-6"
					data-testid="consent-blocked"
				>
					<p>{m.admin_oauth_consent_blocked()}</p>
					<p class="mt-2">
						<a href="/admin/agents" class="text-accent underline underline-offset-4">
							{m.admin_oauth_consent_blocked_link()}
						</a>
					</p>
				</Notice>
			{/if}

			<div class="mb-6 flex justify-end gap-3">
				<form method="POST" action="?{data.request}&/deny">
					<input type="hidden" name="request" value={data.request} />
					<input type="hidden" name="token" value={data.token} />
					<Button data-testid="consent-deny">{m.admin_oauth_consent_deny()}</Button>
				</form>
				{#if !(data.blocked || form?.blocked)}
					<form method="POST" action="?{data.request}&/approve">
						<input type="hidden" name="request" value={data.request} />
						<input type="hidden" name="token" value={data.token} />
						<Button variant="primary" data-testid="consent-approve">
							{m.admin_oauth_consent_approve()}
						</Button>
					</form>
				{/if}
			</div>

			<Notice
				tone="info"
				title={m.admin_oauth_consent_destination_title()}
				data-testid="consent-destination"
			>
				<p>
					{destination[0]}<strong
						class="font-semibold text-ink"
						data-testid="consent-redirect-host"
					>
						{data.redirectHost}
					</strong>{destination[1]}
				</p>
				<dl class="mt-3 grid gap-1 text-sm">
					<dt>{m.admin_oauth_consent_redirect_uri()}</dt>
					<dd
						class="mb-2 font-mono wrap-anywhere text-ink select-all"
						data-testid="consent-redirect-uri"
					>
						{data.redirectUri}
					</dd>
					<dt>{m.admin_oauth_consent_client_id()}</dt>
					<dd class="font-mono wrap-anywhere text-ink select-all" data-testid="consent-client-id">
						{data.clientIdUrl}
					</dd>
				</dl>
			</Notice>
		{/if}
	</Panel>
</div>
