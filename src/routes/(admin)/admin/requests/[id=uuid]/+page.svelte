<script lang="ts">
	import Building2 from '@lucide/svelte/icons/building-2';
	import FileText from '@lucide/svelte/icons/file-text';
	import Layers from '@lucide/svelte/icons/layers';
	import Mail from '@lucide/svelte/icons/mail';
	import { nameOf } from '#lib/admin/names.ts';
	import Avatar from '#lib/components/ui/Avatar.svelte';
	import Badge from '#lib/components/ui/Badge.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import DescriptionList from '#lib/components/ui/DescriptionList.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Switch from '#lib/components/ui/Switch.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import Textarea from '#lib/components/ui/Textarea.svelte';
	import OptionCard from '#lib/components/admin/OptionCard.svelte';
	import AuditEventList from '#lib/components/admin/AuditEventList.svelte';
	import RequestStateBadge from '#lib/components/admin/RequestStateBadge.svelte';
	import RequestTimeline from '#lib/components/admin/RequestTimeline.svelte';
	import { formatDate } from '#lib/format.ts';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { scopeTierLabel } from '#lib/admin/words.ts';
	import { tierLabel } from '#lib/portal/words.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { SvelteSet } from 'svelte/reactivity';
	import type { ScopeTier } from '#lib/access-types.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	let decided = $derived(data.request.status === 'approved' || data.request.status === 'denied');
	let purged = $derived(data.request.requesterPurged);

	let requirements = $derived(
		data.proposed.flatMap((id) => {
			const template = data.templates.find((row) => row.id === id);
			return template ? [template] : [];
		})
	);

	const waived = new SvelteSet<string>();

	let termOverride: number | null = $state(null);
	let termDays = $derived(termOverride ?? data.defaultTermDays);

	let outstanding = $derived(requirements.filter((row) => !waived.has(row.id)).length);
	let resolvedExpiry = $derived(
		Number.isInteger(termDays) && termDays > 0
			? new Date(Date.now() + termDays * 24 * 60 * 60 * 1000)
			: null
	);

	let open = $derived(!decided && !data.request.closedByErasure);

	let asked = $derived(new Set(data.request.requestedDocumentIds));
	let askedDocuments = $derived(data.documents.filter((doc) => asked.has(doc.id)));
	let askedGone = $derived(asked.size - askedDocuments.length);

	const LEGEND = 'mb-2 text-sm font-medium text-ink-muted';

	const SHOWN = {
		approve: 'group-has-[[data-reveals=approve]:checked]/decision:grid',
		request_info: 'group-has-[[data-reveals=request-info]:checked]/decision:grid',
		deny: 'group-has-[[data-reveals=deny]:checked]/decision:grid'
	};

	// Whole strings: Tailwind reads class names from the source and cannot assemble one.
	const COVERED: Record<ScopeTier, string> = {
		request: 'group-has-[input[name=tiers][value=request]:checked]/scope:inline-flex',
		nda: 'group-has-[input[name=tiers][value=nda]:checked]/scope:inline-flex'
	};
</script>

{#snippet lead()}
	<Avatar size="lg" name={data.request.name} email={purged ? null : data.request.email} />
{/snippet}

{#snippet subtitle()}
	<span data-testid="request-detail-identity" class="flex flex-wrap gap-x-4 gap-y-1">
		<a
			href={localizePath(`/admin/companies/${data.request.companyDomain}`, data.locale)}
			class="inline-flex items-center gap-1.5 text-ink underline-offset-4 hover:underline"
		>
			<Building2 size={15} class="shrink-0 text-ink-muted" aria-hidden="true" />
			{data.request.company}
		</a>
		<a
			href="mailto:{data.request.email}"
			class="inline-flex items-center gap-1.5 underline-offset-4 hover:underline"
		>
			<Mail size={15} class="shrink-0" aria-hidden="true" />
			{data.request.email}
		</a>
	</span>
{/snippet}

{#snippet status()}
	<span data-testid="request-detail-status">
		<RequestStateBadge
			status={data.request.status}
			decidedByStaffId={data.request.decidedByStaffId}
			closedByErasure={data.request.closedByErasure}
			waitingSince={data.request.createdAt}
		/>
	</span>
{/snippet}

<PageHeader
	title={purged ? m.admin_request_erased_title() : data.request.name}
	{lead}
	subtitle={purged ? null : subtitle}
	actions={status}
/>

{#if form?.field}
	<p data-testid="decision-error" role="alert" class="mb-4 max-w-prose text-sm text-danger">
		{form.message === 'too-long'
			? m.admin_decision_question_too_long()
			: form.field === 'question'
				? m.admin_decision_question_required()
				: form.message === 'verdict-required'
					? m.admin_decision_verdict_required()
					: form.message === 'unrenderable'
						? m.admin_requirement_unrenderable()
						: form.message === 'question-not-current'
							? m.admin_decision_question_not_current()
							: m.admin_decision_error()}
	</p>
{/if}

<div class="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
	<div class="grid min-w-0 gap-6">
		<Panel title={m.admin_request_panel()}>
			<DescriptionList>
				{#if purged}
					<dt>{m.admin_justification()}</dt>
					<dd class="text-ink-muted" data-testid="request-detail-purpose-erased">
						{m.admin_requester_purged()}
					</dd>
				{:else if data.request.justification}
					<dt>{m.admin_justification()}</dt>
					<dd class="whitespace-pre-line">{data.request.justification}</dd>
				{/if}

				<dt>{m.admin_request_asked_for()}</dt>
				<dd data-testid="request-detail-asked">
					<ul class="grid gap-1.5">
						{#each data.request.tiers as tier (tier)}
							<li class="flex items-start gap-2">
								<Layers size={15} class="mt-1 shrink-0 text-ink-muted" aria-hidden="true" />
								{scopeTierLabel(tier)}
							</li>
						{/each}
						{#each askedDocuments as doc (doc.id)}
							<li class="flex items-start gap-2">
								<FileText size={15} class="mt-1 shrink-0 text-ink-muted" aria-hidden="true" />
								{doc.title}
							</li>
						{/each}
						{#if askedGone > 0}
							<li class="text-ink-muted">{m.admin_request_asked_gone({ count: askedGone })}</li>
						{/if}
						{#if data.request.tiers.length === 0 && data.request.documentCount === 0}
							<li class="text-ink-muted">{m.admin_scope_empty()}</li>
						{/if}
					</ul>
				</dd>
			</DescriptionList>
		</Panel>

		{#if data.request.closedByErasure}
			<p data-testid="decision-erased" class="max-w-prose text-sm text-ink-muted">
				{m.admin_decision_erased()}
			</p>
		{:else if !decided}
			<form method="POST" action="?/decide">
				<Panel title={m.admin_decision_grant()} description={m.admin_decision_grant_hint()}>
					<div class="group/scope grid gap-6">
						<fieldset class="grid gap-2">
							<legend class={LEGEND}>
								{m.admin_decision_documents()}
							</legend>

							{#each data.documents as doc (doc.id)}
								<OptionCard
									name="documentIds"
									value={doc.id}
									data-testid="decision-document-{doc.slug}"
									checked={asked.has(doc.id)}
									title={doc.title}
								>
									<Badge>{tierLabel(doc.tier, 'list')}</Badge>
									{#if asked.has(doc.id)}
										<Badge tone="info">{m.admin_request_asked_for()}</Badge>
									{/if}
									<span class="hidden {COVERED[doc.tier]}">
										<Badge tone="ok">{m.admin_decision_covered()}</Badge>
									</span>
								</OptionCard>
							{:else}
								<p class="text-sm text-ink-muted">{m.admin_decision_no_documents()}</p>
							{/each}
						</fieldset>

						<fieldset>
							<legend class={LEGEND}>
								{m.admin_decision_tiers()}
							</legend>

							<div class="grid gap-2 sm:grid-cols-2">
								{#each data.tiers as tier (tier)}
									<OptionCard
										name="tiers"
										value={tier}
										data-testid="decision-tier-{tier}"
										checked={data.request.tiers.includes(tier)}
										title={scopeTierLabel(tier)}
										hint={m.admin_decision_tier_hint({
											count: data.documents.filter((doc) => doc.tier === tier).length
										})}
									/>
								{/each}
							</div>
						</fieldset>

						{#if data.groups.length > 0}
							<fieldset>
								<legend class={LEGEND}>
									{m.admin_decision_groups()}
								</legend>

								<div class="grid gap-2 sm:grid-cols-2">
									{#each data.groups as group (group.id)}
										<OptionCard
											name="groupIds"
											value={group.id}
											data-testid="decision-group-{group.slug}"
											title={nameOf(group.names, data.locale, data.defaultLocale) ?? group.slug}
											hint={m.admin_scope_document_count({ count: group.documentCount })}
										/>
									{/each}
								</div>
							</fieldset>
						{/if}

						<fieldset class="grid gap-2">
							<legend class={LEGEND}>
								{m.admin_requirements()}
							</legend>

							{#if data.noDefaultAgreement}
								<p data-testid="requirement-no-default" class="text-sm text-danger">
									{m.admin_requirement_no_default()}
								</p>
							{:else if requirements.length === 0}
								<p class="text-sm text-ink-muted">{m.admin_requirement_none()}</p>
							{/if}

							{#each requirements as row (row.id)}
								{@const isWaived = waived.has(row.id)}
								<div
									data-testid="requirement-row"
									class="rounded-lg border border-line px-3 py-2.5"
								>
									<input type="hidden" name="requirements" value={row.id} />

									<div class="flex flex-wrap items-start gap-x-4 gap-y-2">
										<div class="grid min-w-0 grow basis-48 gap-0.5">
											<span class="font-medium wrap-anywhere">
												{nameOf(row.names, data.locale, data.defaultLocale) ?? row.slug}
											</span>
											{#if row.effectiveVersionNumber === null}
												<span class="text-sm text-warn">
													{m.admin_agreement_no_effective_version()}
												</span>
											{:else}
												<span class="text-sm text-ink-muted">
													{isWaived
														? m.admin_requirement_waived_hint()
														: m.admin_requirement_required_hint()}
												</span>
											{/if}
										</div>

										<label class="flex cursor-pointer items-center gap-2 text-sm font-medium">
											<Switch
												name="waived"
												value={row.id}
												onchange={(on) => (on ? waived.add(row.id) : waived.delete(row.id))}
												data-testid="requirement-waive"
											/>
											{m.admin_requirement_waive()}
										</label>
									</div>

									{#if isWaived}
										<label class="mt-3 block">
											<span class="mb-1 block text-sm">{m.admin_requirement_reason()}</span>
											<Input
												name="reason.{row.id}"
												data-testid="requirement-reason"
												class="w-full"
											/>
										</label>
									{/if}
								</div>
							{/each}
						</fieldset>
					</div>
				</Panel>

				<div class="group/decision mt-6">
					<Panel title={m.admin_decision_title()} description={m.admin_decision_title_hint()}>
						<div class="grid gap-5">
							<input
								type="hidden"
								name="questionAskedAt"
								value={data.request.questionAskedAt?.toISOString() ?? ''}
							/>

							<fieldset>
								<legend class="sr-only">{m.admin_decision_title()}</legend>
								<div class="grid gap-2 sm:grid-cols-3">
									<OptionCard
										type="radio"
										name="decision"
										value="approve"
										data-reveals="approve"
										required
										checked={form?.decision === 'approve'}
										data-testid="decision-verdict-approve"
										title={m.admin_decision_approve()}
										hint={m.admin_decision_approve_hint()}
									/>
									<OptionCard
										type="radio"
										name="decision"
										value="request_info"
										data-reveals="request-info"
										checked={form?.decision === 'request_info'}
										data-testid="decision-verdict-request-info"
										title={m.admin_decision_request_info()}
										hint={m.admin_decision_request_info_hint()}
									/>
									<OptionCard
										type="radio"
										name="decision"
										value="deny"
										data-reveals="deny"
										checked={form?.decision === 'deny'}
										data-testid="decision-verdict-deny"
										title={m.admin_decision_deny()}
										hint={m.admin_decision_deny_card_hint()}
									/>
								</div>
							</fieldset>

							<div class="hidden gap-3 {SHOWN.approve}">
								<label class="block max-w-xs">
									<span class="mb-1 block text-sm font-medium">{m.admin_decision_term_days()}</span>
									<Input
										type="number"
										min="1"
										max="3650"
										name="termDays"
										value={termDays}
										oninput={(event) => (termOverride = event.currentTarget.valueAsNumber)}
										data-testid="decision-term-days"
										class="w-full"
									/>
								</label>
								<p data-testid="decision-term-hint" class="text-sm text-ink-muted">
									{#if outstanding > 0}
										{m.admin_term_from_acceptance()}
									{:else if resolvedExpiry}
										{m.admin_term_until({ date: formatDate(resolvedExpiry, data.locale) })}
									{/if}
								</p>
								<Button variant="primary" data-testid="decision-approve" class="justify-self-start">
									{m.admin_decision_approve()}
								</Button>
							</div>

							<!-- Not `required`: one form serves all three decisions, so that would block the others. -->
							<div class="hidden gap-3 {SHOWN.request_info}">
								<label class="block">
									<span class="mb-1 block text-sm font-medium">{m.admin_decision_question()}</span>
									<Textarea
										name="question"
										rows={3}
										maxlength={2000}
										value={form?.question ?? ''}
										class="w-full"
										data-testid="decision-question"
									/>
								</label>
								<p data-testid="decision-question-hint" class="text-sm text-ink-muted">
									{#if data.mailOff}
										{m.admin_decision_request_info_mail_off()}
									{:else if data.questionReplyTo}
										{m.admin_decision_request_info_sends({ address: data.questionReplyTo })}
									{:else}
										{m.admin_decision_request_info_sends_no_reply()}
									{/if}
								</p>
								<Button
									variant="secondary"
									data-testid="decision-request-info"
									class="justify-self-start"
								>
									{m.admin_decision_send_question()}
								</Button>
							</div>

							<div class="hidden gap-3 {SHOWN.deny}">
								<label class="block">
									<span class="mb-1 block text-sm font-medium">{m.admin_decision_reason()}</span>
									<Textarea name="reason" rows={3} class="w-full" data-testid="decision-reason" />
								</label>
								<p data-testid="decision-deny-hint" class="text-sm text-ink-muted">
									{data.mailOff
										? m.admin_decision_deny_hint_mail_off()
										: m.admin_decision_deny_hint()}
								</p>
								<Button variant="danger" data-testid="decision-deny" class="justify-self-start">
									{m.admin_decision_deny()}
								</Button>
							</div>
						</div>
					</Panel>
				</div>
			</form>
		{/if}
	</div>

	<div class="grid min-w-0 gap-6">
		<Panel title={m.admin_request_timeline()}>
			<RequestTimeline
				entries={data.timeline}
				locale={data.locale}
				{open}
				since={data.request.createdAt}
				reason={data.request.decidedByStaffId && !data.request.closedByErasure
					? data.request.reason
					: null}
			/>
		</Panel>

		<Panel title={m.admin_request_history()}>
			<AuditEventList entries={data.history} locale={data.locale} testId="request-history" />
			{#if !purged}
				<a
					href={localizePath(`/admin/companies/${data.request.companyDomain}`, data.locale)}
					data-testid="request-history-company"
					class="mt-3 inline-block text-sm wrap-anywhere text-accent underline underline-offset-4"
				>
					{m.admin_request_history_company({ domain: data.request.companyDomain })}
				</a>
			{/if}
		</Panel>
	</div>
</div>
