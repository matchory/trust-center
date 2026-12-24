<script lang="ts">
	import { enhance } from '$app/forms';
	import { page } from '$app/state';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import Button from '#lib/components/ui/Button.svelte';
	import ConfirmAction from '#lib/components/admin/ConfirmAction.svelte';
	import Badge from '#lib/components/ui/Badge.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import { staffRoleLabel } from '#lib/admin/words.ts';
	import { formatDateTime } from '#lib/format.ts';
	import { languageName } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import SecretReveal from '#lib/components/admin/SecretReveal.svelte';
	import { localizePath } from '#lib/i18n/locale.ts';
	import AgentSetup from './AgentSetup.svelte';
	import RegisteredClients from './RegisteredClients.svelte';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const base = $derived(localizePath('/admin/agents', data.locale));
	const asked = $derived(page.url.searchParams);
	const connecting = $derived(asked.has('connect'));
	const setupOpen = $derived(connecting || data.grants.length === 0);
	const home = $derived(connecting ? `${base}?connect` : base);

	const REVIEW_LABELS: Record<NonNullable<typeof data.review>['types'][number], () => string> = {
		answers: m.nav_faq,
		controls: m.nav_controls,
		certifications: m.nav_certifications,
		subprocessors: m.nav_subprocessors,
		posture: m.nav_posture,
		documents: m.nav_documents,
		updates: m.nav_updates,
		agreements: m.nav_agreements
	};

	const FIELD_LABELS: Record<string, () => string> = {
		title: m.admin_title,
		body: m.admin_body,
		description: m.admin_description,
		summary: m.admin_summary,
		question: m.admin_question,
		answer: m.admin_answer,
		scope: m.admin_scope,
		label: m.admin_posture_label,
		statement: m.admin_posture_statement,
		purpose: m.subprocessors_purpose,
		dataCategories: m.subprocessors_data
	};
	const fieldLabel = (field: string) => FIELD_LABELS[field]?.() ?? field;
	const language = (locale: string) => languageName(locale, data.locale);

	/** As `blocksConnection` (oauth/grants.ts) decides it; keep the two in step. */
	const blocksAfterRevoke = (grant: { issuer: string | null; staffUserId: string }) =>
		grant.issuer !== null || grant.staffUserId !== data.staff.id;

	const resourceLabel = (resource: string) =>
		resource.endsWith('/api/v2') ? m.admin_agents_resource_api() : m.admin_agents_resource_mcp();

	const issuerId = (issuer: string) => issuer.slice(issuer.lastIndexOf('/') + 1);
</script>

<PageHeader title={m.nav_agents()}>
	{#snippet subtitle()}
		<span data-testid="agents-intro">
			{m.admin_agents_intro()}
			{#if data.staff.role !== 'contributor'}
				<span data-testid="agents-intro-confirm">{m.admin_agents_intro_confirm()}</span>
			{/if}
		</span>
	{/snippet}
	{#snippet actions()}
		{#if data.mcpUrl && !setupOpen}
			<Button href="{base}?connect" data-testid="agents-connect">
				{m.admin_agents_setup_title()}
			</Button>
		{/if}
	{/snippet}
</PageHeader>

{#if form?.secret}
	<SecretReveal
		title={m.admin_agents_client_secret_title({ name: form.secretFor })}
		secret={form.secret}
		doneHref={home}
		testId="agent-client-secret"
	/>
{/if}

{#if data.mcpUrl && setupOpen}
	<AgentSetup
		mcpUrl={data.mcpUrl}
		oauth={data.oauth}
		closeHref={data.grants.length > 0 ? base : null}
	/>
{/if}

<div
	class="grid grid-cols-1 items-start gap-6 {data.review
		? 'lg:grid-cols-[minmax(0,1fr)_20rem]'
		: ''}"
>
	<div class="grid min-w-0 grid-cols-1 gap-6">
		<Panel title={m.admin_agents_pending()} count={data.pending.length || null}>
			{#if form?.message}
				<p role="alert" class="mb-3 text-sm text-danger" data-testid="pending-failed">
					{m.admin_agents_pending_failed({ reason: form.message })}
				</p>
			{/if}
			{#if data.pending.length === 0}
				<p class="text-sm text-ink-muted" data-testid="agents-pending-empty">
					{m.admin_agents_pending_none()}
				</p>
			{:else}
				<ul class="divide-y divide-line text-sm">
					{#each data.pending as action (action.id)}
						<li
							class="flex flex-wrap items-center gap-3 py-3 first:pt-0 last:pb-0"
							data-testid="pending-{action.id}"
						>
							<span class="min-w-0 grow">
								<span class="block font-medium">{action.description}</span>
								<span class="block text-ink-muted">
									{m.admin_agents_pending_from({
										host: action.clientHost,
										date: formatDateTime(action.createdAt, data.locale)
									})}
								</span>
							</span>
							<form method="POST" action="?/confirm" use:enhance={guardSubmit}>
								<input type="hidden" name="pendingId" value={action.id} />
								<Button size="sm" variant="primary" data-testid="pending-confirm-{action.id}">
									{m.admin_agents_confirm()}
								</Button>
							</form>
							<form method="POST" action="?/reject" use:enhance={guardSubmit}>
								<input type="hidden" name="pendingId" value={action.id} />
								<Button size="sm" data-testid="pending-reject-{action.id}">
									{m.admin_agents_reject()}
								</Button>
							</form>
							<!-- Written by the agent: print it as text, never render it as Markdown or HTML. -->
							{#each action.translations ?? [] as entry (`${entry.locale}-${entry.field}`)}
								<div class="basis-full">
									<span class="block text-xs font-medium text-ink-muted">
										{m.admin_agents_pending_field({
											field: fieldLabel(entry.field),
											locale: language(entry.locale)
										})}
									</span>
									<pre
										data-testid="pending-text-{action.id}-{entry.locale}-{entry.field}"
										class="mt-1 max-h-64 overflow-auto rounded bg-panel-muted p-2 text-xs whitespace-pre-wrap">{entry.text}</pre>
								</div>
							{/each}
						</li>
					{/each}
				</ul>
			{/if}
		</Panel>

		<Panel title={m.admin_agents_connected()}>
			{#if data.grants.length === 0}
				<p class="text-sm text-ink-muted" data-testid="agents-empty">
					{m.admin_agents_empty_title()}
				</p>
			{:else}
				<ul class="divide-y divide-line text-sm">
					{#each data.grants as grant (grant.id)}
						<li
							class="flex flex-wrap items-start gap-3 py-3 first:pt-0 last:pb-0"
							data-testid="agent-grant-{grant.id}"
						>
							<div class="grid min-w-0 grow basis-60 gap-1">
								<span class="text-base font-medium wrap-anywhere">{grant.clientHost}</span>
								<div class="flex flex-wrap gap-x-4 gap-y-1 text-ink-muted">
									{#if data.isAdmin}<span>{grant.staffName}</span>{/if}
									<span data-testid="agent-resource-{grant.id}">
										{resourceLabel(grant.resource)}
									</span>
									<span data-testid="agent-role-{grant.id}">
										{m.admin_agents_acts_as({ role: staffRoleLabel(grant.role) })}
									</span>
									<span>
										{m.admin_agents_since({ date: formatDateTime(grant.createdAt, data.locale) })}
									</span>
									<span>
										{grant.lastUsedAt
											? m.admin_agents_last_used({
													date: formatDateTime(grant.lastUsedAt, data.locale)
												})
											: m.admin_agents_never_used()}
									</span>
								</div>
								{#if grant.issuer}
									<span class="text-ink-muted" data-testid="agent-issuer-{grant.id}">
										{m.admin_agents_issuer({ issuer: issuerId(grant.issuer) })}
									</span>
								{/if}
							</div>
							<ConfirmAction
								action="?/revoke"
								size="sm"
								testId="agent-revoke-{grant.id}"
								label={m.admin_agents_revoke()}
								sentence={blocksAfterRevoke(grant)
									? m.admin_agents_revoke_confirm({ host: grant.clientHost })
									: m.admin_agents_revoke_confirm_own({ host: grant.clientHost })}
								overlay
							>
								{#snippet fields()}
									<input type="hidden" name="grantId" value={grant.id} />
								{/snippet}
							</ConfirmAction>
						</li>
					{/each}
				</ul>
			{/if}
			{#if data.blocked.length > 0}
				<details class="mt-4 border-t border-line pt-4 text-sm" data-testid="agents-blocked">
					<summary class="w-fit cursor-pointer text-ink-muted">
						{m.admin_agents_blocked_count({ count: data.blocked.length })}
					</summary>
					<p class="my-3 max-w-prose text-ink-muted">{m.admin_agents_blocked_intro()}</p>
					<ul class="divide-y divide-line text-sm">
						{#each data.blocked as grant (grant.id)}
							<li
								class="flex flex-wrap items-center gap-3 py-3 first:pt-0 last:pb-0"
								data-testid="agent-blocked-{grant.id}"
							>
								<span class="min-w-0 grow">
									<span class="block font-medium">{grant.clientHost}</span>
									<span class="block text-ink-muted">
										{resourceLabel(grant.resource)},
										{[
											...(data.isAdmin ? [grant.staffName] : []),
											m.admin_agents_blocked_since({
												date: formatDateTime(grant.revokedAt, data.locale)
											})
										].join(', ')}
									</span>
								</span>
								{#if grant.reallowable}
									<form method="POST" action="?/reallow" use:enhance={guardSubmit}>
										<input type="hidden" name="grantId" value={grant.id} />
										<Button size="sm" data-testid="agent-reallow-{grant.id}">
											{m.admin_agents_reallow()}
										</Button>
									</form>
								{:else}
									<span
										class="max-w-xs text-ink-muted"
										data-testid="agent-reallow-admin-only-{grant.id}"
									>
										{m.admin_agents_reallow_admin_only()}
									</span>
								{/if}
							</li>
						{/each}
					</ul>
				</details>
			{/if}
		</Panel>

		{#if data.clients}
			<RegisteredClients
				clients={data.clients}
				{form}
				locale={data.locale}
				registering={asked.has('register')}
				registerHref="{base}?register{connecting ? '&connect' : ''}"
				closeHref={home}
				keep={connecting ? '&connect' : ''}
			/>
		{/if}
	</div>

	{#if data.review}
		<section data-testid="agents-review">
			<Panel
				title={m.admin_agents_review()}
				help={{
					title: m.admin_agents_review_how(),
					body: m.admin_agents_review_how_text(),
					'data-testid': 'agents-review-how'
				}}
			>
				<div class="grid gap-4 text-sm">
					{#if data.review.reviewed.length > 0}
						<ul class="flex flex-wrap gap-2" data-testid="agents-reviewed">
							{#each data.review.reviewed as type (type)}
								<li><Badge>{REVIEW_LABELS[type]()}</Badge></li>
							{/each}
						</ul>
					{:else}
						<p class="text-ink-muted" data-testid="agents-reviewed">
							{m.admin_agents_review_none()}
						</p>
					{/if}
					<details>
						<summary class="w-fit cursor-pointer text-accent" data-testid="agents-review-change">
							{m.admin_agents_review_change()}
						</summary>
						<div class="mt-3 grid gap-3">
							<p class="text-ink-muted">{m.admin_agents_review_intro()}</p>
							<form method="POST" action="?/review" use:enhance={guardSubmit} class="grid gap-3">
								<div class="grid gap-1.5">
									{#each data.review.types as type (type)}
										<label class="flex items-center gap-2 text-sm">
											<input
												type="checkbox"
												name="review"
												value={type}
												defaultChecked={data.review.reviewed.includes(type)}
												data-testid="agents-review-{type}"
											/>
											{REVIEW_LABELS[type]()}
										</label>
									{/each}
								</div>
								<div class="flex items-center gap-3">
									<Button size="sm" data-testid="agents-review-save">
										{m.admin_agents_review_save()}
									</Button>
									{#if form?.reviewSaved}
										<p data-testid="agents-review-saved" class="text-sm text-ok">
											{m.admin_saved()}
										</p>
									{/if}
								</div>
							</form>
						</div>
					</details>
				</div>
			</Panel>
		</section>
	{/if}
</div>
