<script lang="ts">
	import { nameOf } from '#lib/admin/names.ts';
	import Button from '#lib/components/ui/Button.svelte';
	import DescriptionList from '#lib/components/ui/DescriptionList.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import Textarea from '#lib/components/ui/Textarea.svelte';
	import RequestStateBadge from '#lib/components/admin/RequestStateBadge.svelte';
	import ScopeSummary from '#lib/components/admin/ScopeSummary.svelte';
	import { elapsedParts, formatDate, formatDateTime } from '#lib/format.ts';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { scopeTierLabel } from '#lib/admin/words.ts';
	import AuditEventList from '#lib/components/admin/AuditEventList.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	let decided = $derived(data.request.status === 'approved' || data.request.status === 'denied');

	let requirements = $derived(
		data.proposed.flatMap((id) => {
			const template = data.templates.find((row) => row.id === id);
			return template ? [template] : [];
		})
	);

	let waived: string[] = $state([]);

	let termOverride: number | null = $state(null);
	let termDays = $derived(termOverride ?? data.defaultTermDays);

	let provenance = $derived.by(() => {
		const parts = [
			m.admin_request_received_at({ at: formatDateTime(data.request.createdAt, data.locale) })
		];
		if (!data.arrival) return parts.join(', ');

		parts.push(
			m.admin_request_verified_at({ at: formatDateTime(data.arrival.verifiedAt, data.locale) })
		);

		if (!decided) {
			const { days, hours, minutes } = elapsedParts(data.request.createdAt);
			parts.push(
				days > 0
					? m.admin_request_waiting_for({ days, hours })
					: hours > 0
						? m.admin_request_waiting_for_hours({ hours })
						: minutes > 0
							? m.admin_request_waiting_for_minutes({ minutes })
							: m.admin_request_waiting_for_moment()
			);
		}

		const rule = data.arrival.rule;
		parts.push(
			!rule
				? m.admin_request_arrival_no_rule()
				: rule.pattern
					? m.admin_request_arrival_rule({ pattern: rule.pattern })
					: m.admin_request_arrival_rule_deleted()
		);

		return parts.join(', ');
	});

	let outstanding = $derived(requirements.filter((row) => !waived.includes(row.id)).length);
	let resolvedExpiry = $derived(
		Number.isInteger(termDays) && termDays > 0
			? new Date(Date.now() + termDays * 24 * 60 * 60 * 1000)
			: null
	);
</script>

<PageHeader title={data.request.email} description={provenance} />

<div class="mb-6 grid max-w-2xl grid-cols-1 gap-6">
	<Panel>
		<DescriptionList>
			<dt>{m.admin_requester()}</dt>
			<dd>{data.request.name}, {data.request.company}</dd>

			<dt>{m.admin_status()}</dt>
			<dd data-testid="request-detail-status">
				<RequestStateBadge
					status={data.request.status}
					decidedByStaffId={data.request.decidedByStaffId}
					closedByErasure={data.request.closedByErasure}
					waitingSince={data.request.createdAt}
				/>
			</dd>

			<dt>{m.admin_scope()}</dt>
			<dd>
				<ScopeSummary tiers={data.request.tiers} documentCount={data.request.documentCount} />
			</dd>

			{#if data.request.requesterPurged}
				<dt>{m.admin_justification()}</dt>
				<dd class="text-ink-muted" data-testid="request-detail-purpose-erased">
					{m.admin_requester_purged()}
				</dd>
			{:else if data.request.justification}
				<dt>{m.admin_justification()}</dt>
				<dd class="whitespace-pre-line">{data.request.justification}</dd>
			{/if}

			{#if data.request.reason}
				<dt>{m.admin_decision_reason()}</dt>
				<dd>{data.request.reason}</dd>
			{/if}

			{#if data.request.questionAskedAt}
				<dt>{m.admin_request_question_asked_at()}</dt>
				<dd data-testid="request-detail-question-asked">
					{formatDateTime(data.request.questionAskedAt, data.locale)}
				</dd>
			{/if}

			{#if data.request.decidedAt}
				<dt>{m.admin_decided_at()}</dt>
				<dd>{formatDate(data.request.decidedAt, data.locale)}</dd>
			{/if}
		</DescriptionList>
	</Panel>

	<Panel title={m.admin_request_history()}>
		<AuditEventList entries={data.history} locale={data.locale} testId="request-history" />
		<a
			href={localizePath(`/admin/companies/${data.request.companyDomain}`, data.locale)}
			data-testid="request-history-company"
			class="mt-3 inline-block text-sm wrap-anywhere text-accent underline underline-offset-4"
		>
			{m.admin_request_history_company({ domain: data.request.companyDomain })}
		</a>
	</Panel>
</div>

{#if form?.field}
	<p data-testid="decision-error" class="mb-4 max-w-prose text-sm text-danger">
		{form.message === 'too-long'
			? m.admin_decision_question_too_long()
			: form.field === 'question'
				? m.admin_decision_question_required()
				: form.message === 'unrenderable'
					? m.admin_requirement_unrenderable()
					: form.message === 'question-not-current'
						? m.admin_decision_question_not_current()
						: m.admin_decision_error()}
	</p>
{/if}

{#if data.request.closedByErasure || (!decided && data.request.requesterPurged)}
	<p data-testid="decision-erased" class="max-w-prose text-sm text-ink-muted">
		{m.admin_decision_erased()}
	</p>
{:else if !decided}
	<form method="POST" class="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
		<Panel>
			<div class="space-y-5">
				<fieldset>
					<legend class="mb-2 text-sm font-medium">{m.admin_scope()}</legend>

					{#each data.tiers as tier (tier)}
						<label class="mb-2 flex items-center gap-2">
							<input
								type="checkbox"
								name="tiers"
								value={tier}
								data-testid="decision-tier-{tier}"
								checked={data.request.tiers.includes(tier)}
							/>
							<span>{scopeTierLabel(tier)}</span>
						</label>
					{/each}

					{#each data.documents as doc (doc.id)}
						<label class="flex items-center gap-2">
							<input
								type="checkbox"
								name="documentIds"
								value={doc.id}
								data-testid="decision-document-{doc.slug}"
								checked={data.request.requestedDocumentIds.includes(doc.id)}
							/>
							<span>{doc.title}</span>
						</label>
					{/each}
				</fieldset>

				<fieldset>
					<legend class="mb-2 text-sm font-medium">{m.admin_decision_groups()}</legend>

					{#if data.groups.length === 0}
						<p class="text-sm text-ink-muted">{m.admin_no_entries()}</p>
					{/if}

					{#each data.groups as group (group.id)}
						<label class="flex items-center gap-2">
							<input
								type="checkbox"
								name="groupIds"
								value={group.id}
								data-testid="decision-group-{group.slug}"
							/>
							<span>
								{nameOf(group.names, data.locale, data.defaultLocale) ?? group.slug}
							</span>
						</label>
					{/each}
				</fieldset>

				<fieldset>
					<legend class="mb-2 text-sm font-medium">{m.admin_requirements()}</legend>

					{#if data.noDefaultAgreement}
						<p data-testid="requirement-no-default" class="text-sm text-danger">
							{m.admin_requirement_no_default()}
						</p>
					{:else if requirements.length === 0}
						<p class="text-sm text-ink-muted">{m.admin_requirement_none()}</p>
					{/if}

					{#each requirements as row (row.id)}
						<div data-testid="requirement-row" class="mb-3 rounded border border-line p-3">
							<input type="hidden" name="requirements" value={row.id} />

							<p class="text-sm font-medium">
								{nameOf(row.names, data.locale, data.defaultLocale) ?? row.slug}
							</p>

							{#if row.effectiveVersionNumber === null}
								<p class="mt-1 text-sm text-warn">
									{m.admin_agreement_no_effective_version()}
								</p>
							{/if}

							<label class="mt-2 flex items-center gap-2 text-sm">
								<input
									type="checkbox"
									name="waived"
									value={row.id}
									bind:group={waived}
									data-testid="requirement-waive"
								/>
								<span>{m.admin_requirement_waive()}</span>
							</label>

							{#if waived.includes(row.id)}
								<label class="mt-2 block">
									<span class="mb-1 block text-sm">{m.admin_requirement_reason()}</span>
									<Input name="reason.{row.id}" data-testid="requirement-reason" class="w-full" />
								</label>
							{/if}
						</div>
					{/each}
				</fieldset>

				<label class="block">
					<span class="mb-1 block text-sm font-medium">{m.admin_decision_reason()}</span>
					<Textarea name="reason" rows={2} class="w-full" />
				</label>
			</div>
		</Panel>

		<!-- Approve must stay the first submit button in DOM order: that is the one Enter presses. -->
		<div class="grid gap-4">
			<div data-testid="decision-approve-block">
				<Panel title={m.admin_decision_approve()}>
					<div class="grid gap-3">
						<label class="block">
							<span class="mb-1 block text-sm font-medium">{m.admin_decision_term_days()}</span>
							<Input
								type="number"
								min="1"
								max="3650"
								name="termDays"
								value={termDays}
								oninput={(event) => (termOverride = event.currentTarget.valueAsNumber)}
								data-testid="decision-term-days"
							/>
							<span data-testid="decision-term-hint" class="mt-1 block text-sm text-ink-muted">
								{#if outstanding > 0}
									{m.admin_term_from_acceptance()}
								{:else if resolvedExpiry}
									{m.admin_term_until({ date: formatDate(resolvedExpiry, data.locale) })}
								{/if}
							</span>
						</label>
						<Button variant="primary" formaction="?/approve" data-testid="decision-approve">
							{m.admin_decision_approve()}
						</Button>
					</div>
				</Panel>
			</div>

			<Panel
				title={m.admin_decision_deny()}
				description={data.mailOff
					? m.admin_decision_deny_hint_mail_off()
					: m.admin_decision_deny_hint()}
			>
				<div class="grid gap-3">
					<Button variant="danger" formaction="?/deny" data-testid="decision-deny">
						{m.admin_decision_deny()}
					</Button>
				</div>
			</Panel>

			<Panel
				title={m.admin_decision_request_info()}
				description={m.admin_decision_request_info_hint()}
			>
				<div class="grid gap-3">
					<!-- The box below is not `required`: one form serves all three submits, so that would block Approve. -->
					<input
						type="hidden"
						name="questionAskedAt"
						value={data.request.questionAskedAt?.toISOString() ?? ''}
					/>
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
						formaction="?/requestInfo"
						data-testid="decision-request-info"
					>
						{m.admin_decision_send_question()}
					</Button>
				</div>
			</Panel>
		</div>
	</form>
{/if}
