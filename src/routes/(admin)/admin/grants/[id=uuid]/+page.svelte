<script lang="ts">
	import { nameOf } from '#lib/admin/names.ts';
	import ConfirmAction from '#lib/components/admin/ConfirmAction.svelte';
	import DescriptionList from '#lib/components/ui/DescriptionList.svelte';
	import GrantStateBadge from '#lib/components/admin/GrantStateBadge.svelte';
	import Notice from '#lib/components/ui/Notice.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import ScopeSummary from '#lib/components/admin/ScopeSummary.svelte';
	import { formatDay } from '#lib/format.ts';
	import { languageName, localizePath } from '#lib/i18n/locale.ts';
	import { grantHasEnded } from '#lib/nda-types.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	// The deadline is the holder's while they can still accept something, and
	// history once it passed unused. On a grant that waits for anything else the
	// date asks nobody for anything, and the job moves it on.
	let showsDeadline = $derived(
		data.displayState === 'unaccepted' ||
			(data.current?.owed.some((row) => row.signable && !row.acceptedAt) ?? false)
	);
</script>

<PageHeader title={data.grant.email} description={`${data.grant.name}, ${data.grant.company}`} />

{#each data.blocked as blocked (blocked.slug)}
	<!-- A4: a problem that stops a grant working gets its own block, never a red
	     sentence squeezed into a cell. -->
	<div class="mb-6 max-w-prose">
		<Notice
			tone="danger"
			title={data.displayState === 'blocked'
				? m.admin_grant_state_blocked()
				: m.admin_grant_partly_blocked()}
			data-testid="grant-detail-blocked"
		>
			{m.admin_grant_blocked({
				name: nameOf(blocked.names, data.locale, data.defaultLocale) ?? blocked.slug,
				locales:
					blocked.locales.length > 0
						? ` (${m.admin_agreement_blocked_locales({ locales: blocked.locales.map((locale) => languageName(locale, data.locale)).join(', ') })})`
						: ''
			})}
		</Notice>
	</div>
{/each}

<div class="grid max-w-2xl grid-cols-1 gap-6">
	<Panel>
		<DescriptionList>
			<dt>{m.admin_status()}</dt>
			<dd>
				<GrantStateBadge state={data.displayState} data-testid="grant-state-{data.grant.id}" />
			</dd>

			<dt>{m.admin_company()}</dt>
			<dd data-testid="grant-detail-company">
				<a
					href={localizePath(`/admin/companies/${data.grant.companyDomain}`, data.locale)}
					class="underline underline-offset-4"
				>
					{data.grant.company}
				</a>
			</dd>

			<dt>{m.admin_granted_at()}</dt>
			<dd data-testid="grant-detail-granted">{formatDay(data.grant.grantedAt, data.locale)}</dd>

			<dt>{m.admin_expires_at()}</dt>
			<dd>
				{data.grant.expiresAt ? formatDay(data.grant.expiresAt, data.locale) : '—'}
			</dd>

			{#if data.grant.acceptanceDueAt && showsDeadline}
				<dt>{m.admin_grant_acceptance_due()}</dt>
				<dd data-testid="grant-detail-due">{formatDay(data.grant.acceptanceDueAt, data.locale)}</dd>
			{/if}

			{#if data.grant.revokedAt}
				<!-- The date and nothing else: no revocation reason is recorded, and
			     none is invented here (spec §9.3, amended). -->
				<dt>{m.admin_grant_state_revoked()}</dt>
				<dd>{formatDay(data.grant.revokedAt, data.locale)}</dd>
			{/if}

			<dt>{m.admin_scope()}</dt>
			<dd>
				<ScopeSummary
					tiers={data.grant.tiers}
					groupIds={data.grant.groupIds}
					documentCount={data.grant.documentCount}
					groupNames={data.groupNames}
				/>
			</dd>
		</DescriptionList>
	</Panel>

	{#if data.current}
		<Panel title={m.admin_grant_current_title()} description={m.admin_grant_current_hint()}>
			<div class="grid gap-3" data-testid="grant-detail-current">
				{#if data.current.owed.length > 0}
					<ul class="grid gap-3">
						{#each data.current.owed as agreement (agreement.templateId)}
							<li class="grid gap-0.5" data-testid="grant-current-{agreement.slug}">
								<span class="text-sm font-medium">
									{nameOf(agreement.names, data.locale, data.defaultLocale) ?? agreement.slug}
								</span>
								{#if agreement.acceptedAt}
									<span class="text-sm text-ink-muted">{m.admin_grant_current_accepted()}</span>
								{:else if agreement.signable}
									<span class="text-sm text-ink-muted">{m.admin_grant_current_outstanding()}</span>
								{:else}
									<span class="text-sm text-danger">
										{m.admin_agreement_no_effective_version()}
									</span>
								{/if}
							</li>
						{/each}
					</ul>
				{:else if data.current.deliverable > 0}
					<p class="text-sm text-ink-muted">{m.admin_requirement_none()}</p>
				{:else if data.current.unresolvable === 0}
					<p class="text-sm text-ink-muted">{m.admin_grant_current_nothing()}</p>
				{/if}
				{#if data.current.unresolvable > 0}
					<p class="text-sm text-danger" data-testid="grant-current-unresolvable">
						{m.admin_grant_current_unresolvable({ count: data.current.unresolvable })}
					</p>
				{/if}
			</div>
		</Panel>
	{/if}

	<!-- The decision's record, not what the grant asks for now: that follows the
	     agreements its documents carry today (AGREEMENT-OWED-VS-GATE), which the
	     panel and the blocked notice above read. -->
	<Panel title={m.admin_grant_requirements_title()} description={m.admin_grant_requirements_hint()}>
		<ul class="grid gap-3" data-testid="grant-detail-requirements">
			{#each data.requirements as row (row.templateId)}
				<li class="grid gap-0.5">
					<span class="text-sm font-medium">
						{nameOf(row.names, data.locale, data.defaultLocale) ?? row.slug}
					</span>
					<span class="text-sm text-ink-muted">
						{row.disposition === 'waived'
							? m.admin_requirement_waived()
							: m.admin_requirement_required()}{row.reason ? `: ${row.reason}` : ''}
					</span>
					{#if row.disposition === 'required' && row.effectiveVersionNumber === null}
						<span class="text-sm text-danger">{m.admin_agreement_no_effective_version()}</span>
					{/if}
				</li>
			{:else}
				<li class="text-sm text-ink-muted">{m.admin_requirement_none()}</li>
			{/each}
		</ul>
	</Panel>

	{#if !grantHasEnded(data.displayState)}
		<ConfirmAction
			action="?/revoke"
			testId="grant-revoke"
			label={m.admin_revoke()}
			sentence={data.grant.expiresAt
				? m.admin_grant_revoke_confirm({ email: data.grant.email })
				: m.admin_grant_revoke_waiting_confirm({ email: data.grant.email })}
		/>
	{/if}
</div>
