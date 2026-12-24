<script lang="ts">
	import { enhance } from '$app/forms';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import Button from '#lib/components/ui/Button.svelte';
	import ConfirmAction from '#lib/components/admin/ConfirmAction.svelte';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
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

<PageHeader title={m.nav_agents()} />

<p class="-mt-7 mb-8 max-w-prose text-base font-light text-ink-muted" data-testid="agents-intro">
	{m.admin_agents_intro()}
	{#if data.staff.role !== 'contributor'}
		<span data-testid="agents-intro-confirm">{m.admin_agents_intro_confirm()}</span>
	{/if}
</p>

{#if form?.secret}
	<SecretReveal
		title={m.admin_agents_client_secret_title({ name: form.secretFor })}
		secret={form.secret}
		doneHref={localizePath('/admin/agents', data.locale)}
		testId="agent-client-secret"
	/>
{/if}

{#if data.mcpUrl}<AgentSetup mcpUrl={data.mcpUrl} oauth={data.oauth} />{/if}

<section class="mb-8">
	<Panel title={m.admin_agents_pending()}>
		{#if form?.message}
			<p role="alert" class="mb-3 text-sm text-danger" data-testid="pending-failed">
				{m.admin_agents_pending_failed({ reason: form.message })}
			</p>
		{/if}
		{#if data.pending.length === 0}
			<EmptyState
				data-testid="agents-pending-empty"
				title={m.admin_agents_pending_none()}
				message={data.staff.role === 'contributor' ? null : m.admin_agents_pending_empty_message()}
			/>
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
</section>

<section>
	<Panel title={m.admin_agents_connected()}>
		{#if data.grants.length === 0}
			<EmptyState
				data-testid="agents-empty"
				title={m.admin_agents_empty_title()}
				message={m.admin_agents_empty_message()}
			/>
		{:else}
			<ul class="divide-y divide-line text-sm">
				{#each data.grants as grant (grant.id)}
					<li
						class="flex flex-wrap items-center gap-3 py-3 first:pt-0 last:pb-0"
						data-testid="agent-grant-{grant.id}"
					>
						<span class="min-w-0 grow">
							<span class="block font-medium">{grant.clientHost}</span>
							<span class="block text-ink-muted">
								<span data-testid="agent-resource-{grant.id}">
									{resourceLabel(grant.resource)}
								</span>,
								<span data-testid="agent-role-{grant.id}">
									{m.admin_agents_acts_as({ role: staffRoleLabel(grant.role) })}
								</span>,
								{[
									...(data.isAdmin ? [grant.staffName] : []),
									m.admin_agents_since({ date: formatDateTime(grant.createdAt, data.locale) }),
									grant.lastUsedAt
										? m.admin_agents_last_used({
												date: formatDateTime(grant.lastUsedAt, data.locale)
											})
										: m.admin_agents_never_used()
								].join(', ')}
							</span>
							{#if grant.issuer}
								<span class="block text-ink-muted" data-testid="agent-issuer-{grant.id}">
									{m.admin_agents_issuer({ issuer: issuerId(grant.issuer) })}
								</span>
							{/if}
						</span>
						<ConfirmAction
							action="?/revoke"
							size="sm"
							testId="agent-revoke-{grant.id}"
							label={m.admin_agents_revoke()}
							sentence={blocksAfterRevoke(grant)
								? m.admin_agents_revoke_confirm({ host: grant.clientHost })
								: m.admin_agents_revoke_confirm_own({ host: grant.clientHost })}
						>
							{#snippet fields()}
								<input type="hidden" name="grantId" value={grant.id} />
							{/snippet}
						</ConfirmAction>
					</li>
				{/each}
			</ul>
		{/if}
	</Panel>
</section>

{#if data.review}
	<section class="mt-8" data-testid="agents-review">
		<Panel
			title={m.admin_agents_review()}
			help={{
				title: m.admin_agents_review_how(),
				body: m.admin_agents_review_how_text(),
				'data-testid': 'agents-review-how'
			}}
		>
			<p class="mb-3 max-w-2xl text-sm text-ink-muted">{m.admin_agents_review_intro()}</p>
			<form method="POST" action="?/review" use:enhance={guardSubmit} class="grid gap-3">
				<div class="grid gap-1 sm:grid-cols-2">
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
					<Button size="sm" data-testid="agents-review-save">{m.admin_agents_review_save()}</Button>
					{#if form?.reviewSaved}
						<p data-testid="agents-review-saved" class="text-sm text-ok">{m.admin_saved()}</p>
					{/if}
				</div>
			</form>
		</Panel>
	</section>
{/if}

{#if data.clients}
	<RegisteredClients clients={data.clients} {form} locale={data.locale} />
{/if}

{#if data.blocked.length > 0}
	<section class="mt-8" data-testid="agents-blocked">
		<Panel title={m.admin_agents_blocked()}>
			<p class="mb-3 max-w-2xl text-sm text-ink-muted">{m.admin_agents_blocked_intro()}</p>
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
		</Panel>
	</section>
{/if}
