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

	/**
	 * A proposed text's field by its name on the editor, not its key: the
	 * person confirms what a reader would see change. A field this page does
	 * not know yet reads as its key rather than as nothing.
	 */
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

	/**
	 * Whether ending this grant blocks the agent until someone allows it again,
	 * as `blocksConnection` (oauth/grants.ts) decides it: an issuer's grant, or
	 * one ended by somebody other than its person, blocks; a person ending
	 * their own consent can connect again at once.
	 */
	const blocksAfterRevoke = (grant: { issuer: string | null; staffUserId: string }) =>
		grant.issuer !== null || grant.staffUserId !== data.staff.id;

	/** The issuer's own id, the last segment of its URL, which tells two workspaces apart. */
	const issuerId = (issuer: string) => issuer.slice(issuer.lastIndexOf('/') + 1);
</script>

<PageHeader title={m.nav_agents()} />

<!-- A contributor's agent has no tool that publishes or withdraws, so nothing
     waits for them here and the sentence saying so would be untrue for them. -->
<!-- Set as a page header's description, which takes one string and not two. -->
<p class="-mt-7 mb-8 max-w-prose text-base font-light text-ink-muted" data-testid="agents-intro">
	{m.admin_agents_intro()}
	{#if data.staff.role !== 'contributor'}
		<span data-testid="agents-intro-confirm">{m.admin_agents_intro_confirm()}</span>
	{/if}
</p>

<section class="mb-8">
	<Panel title={m.admin_agents_pending()}>
		{#if form?.message}
			<p role="alert" class="mb-3 text-sm text-danger" data-testid="pending-failed">
				{form.message === 'outdated'
					? m.admin_agents_pending_outdated()
					: m.admin_agents_pending_failed({ reason: form.message })}
			</p>
		{/if}
		{#if data.pending.length === 0}
			<!-- The sentence only for the roles it is true of: a contributor's
			     agent has no tool that waits, as the intro above says. -->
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
						<!-- The text an agreement's version would get: what requesters sign,
						     which its description does not say. The agent wrote it, so it is
						     printed as text, never rendered as Markdown or HTML. -->
						{#each action.bodies ?? [] as entry (entry.locale)}
							<div class="basis-full">
								<span class="block text-xs font-medium text-ink-muted">
									{m.admin_agents_pending_body({ locale: language(entry.locale) })}
								</span>
								<pre
									data-testid="pending-body-{action.id}-{entry.locale}"
									class="mt-1 max-h-64 overflow-auto rounded bg-panel-muted p-2 text-xs whitespace-pre-wrap">{entry.body}</pre>
							</div>
						{/each}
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
			<!-- No action: an agent is connected from the agent, which then asks
			     the person here for access. -->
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
								<!-- A grant names one resource, so a client connected to both
								     shows twice; this is what tells the two apart. -->
								<span data-testid="agent-resource-{grant.id}">
									{grant.resource.endsWith('/api/v2')
										? m.admin_agents_resource_api()
										: m.admin_agents_resource_mcp()}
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
		<Panel title={m.admin_agents_review()}>
			<p class="mb-3 max-w-2xl text-sm text-ink-muted">{m.admin_agents_review_intro()}</p>
			<form method="POST" action="?/review" use:enhance={guardSubmit} class="grid gap-3">
				<div class="grid gap-1 sm:grid-cols-2">
					{#each data.review.types as type (type)}
						<label class="flex items-center gap-2 text-sm">
							<input
								type="checkbox"
								name="review"
								value={type}
								checked={data.review.reviewed.includes(type)}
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
								{grant.resource.endsWith('/api/v2')
									? m.admin_agents_resource_api()
									: m.admin_agents_resource_mcp()},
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
