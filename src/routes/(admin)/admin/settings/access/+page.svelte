<script lang="ts">
	import { namesApart } from '#lib/admin/names.ts';
	import { enhance } from '$app/forms';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import StaleNotice from '#lib/components/admin/StaleNotice.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Select from '#lib/components/ui/Select.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import { ACCEPTANCE_SCOPES } from '#lib/nda-types.ts';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	let agreementNames = $derived(namesApart(data.templates, data.locale, data.defaultLocale));
</script>

<PageHeader title={m.admin_access_settings()} />

<StaleNotice {form} />

<form method="POST" use:enhance={guardSubmit} class="grid max-w-2xl gap-4">
	<input type="hidden" name="expectedVersion" value={data.version} />
	<Panel>
		<div class="grid gap-4">
			<Field label={m.admin_grant_default_days()}>
				<Input
					type="number"
					min="1"
					data-testid="access-grant-default-days"
					name="grantDefaultDays"
					value={data.grantDefaultDays}
					required
				/>
				<span class="text-sm text-ink-muted">
					{m.admin_grant_default_days_hint({ days: data.envDefault })}
				</span>
			</Field>

			{#if form?.field === 'grantDefaultDays'}
				<p data-testid="error-grant-default-days" class="text-sm text-danger">
					{m.admin_error_required()}
				</p>
			{/if}

			<Field label={m.admin_agreement_default_template()}>
				<Select name="defaultTemplateId" data-testid="nda-default-template">
					<option value="" selected={data.defaultTemplateId === null}>
						{m.admin_agreement_default_template_none()}
					</option>
					{#each data.templates as template (template.id)}
						<option value={template.id} selected={template.id === data.defaultTemplateId}>
							{agreementNames[template.id]}
						</option>
					{/each}
				</Select>
				{#if data.templates.length === 0}
					<span class="text-sm text-ink-muted" data-testid="nda-default-template-empty">
						{m.admin_agreement_default_template_empty()}
						<a
							href={localizePath('/admin/agreements/new', data.locale)}
							class="text-accent underline underline-offset-4"
						>
							{m.admin_agreement_default_template_create()}
						</a>
					</span>
				{/if}
			</Field>

			{#if form?.field === 'defaultTemplateId'}
				<p data-testid="error-default-template" class="text-sm text-danger">
					{m.admin_error_required()}
				</p>
			{/if}

			<Field label={m.admin_acceptance_scope()}>
				<div class="flex flex-col gap-1" data-testid="acceptance-scope">
					{#each ACCEPTANCE_SCOPES as option (option)}
						<label class="flex items-center gap-2 text-sm">
							<input
								type="radio"
								name="acceptanceScope"
								value={option}
								defaultChecked={option === data.acceptanceScope}
							/>
							{option === 'domain'
								? m.admin_acceptance_scope_domain()
								: m.admin_acceptance_scope_person()}
						</label>
					{/each}
				</div>
				<span class="text-sm text-ink-muted">{m.admin_acceptance_scope_hint()}</span>
			</Field>

			{#if form?.field === 'acceptanceScope'}
				<p data-testid="error-acceptance-scope" class="text-sm text-danger">
					{m.admin_error_required()}
				</p>
			{/if}

			<Field label={m.admin_acceptance_due_days()}>
				<Input
					type="number"
					min="1"
					data-testid="acceptance-due-days"
					name="acceptanceDueDays"
					value={data.acceptanceDueDays}
					required
				/>
				<span class="text-sm text-ink-muted">
					{m.admin_acceptance_due_days_hint({ days: data.acceptanceDueDaysEnvDefault })}
				</span>
			</Field>

			{#if form?.field === 'acceptanceDueDays'}
				<p data-testid="error-acceptance-due-days" class="text-sm text-danger">
					{m.admin_error_required()}
				</p>
			{/if}

			<Field label={m.admin_access_response_time()} hint={m.admin_access_response_time_hint()}>
				<Select
					name="responseTimeDays"
					data-testid="access-response-time"
					invalid={form?.field === 'responseTimeDays'}
				>
					<option value="" selected={data.responseTimeDays === null}>
						{m.admin_access_response_time_none()}
					</option>
					{#each data.responseTimeChoices as days (days)}
						<option value={days} selected={days === data.responseTimeDays}>
							{days === 1
								? m.admin_access_response_time_one()
								: m.admin_access_response_time_other({ days })}
						</option>
					{/each}
				</Select>
			</Field>

			{#if form?.field === 'responseTimeDays'}
				<p data-testid="error-response-time" class="text-sm text-danger">
					{m.admin_access_response_time_invalid()}
				</p>
			{/if}

			<div class="grid gap-1">
				<label class="flex items-center gap-2 text-sm font-medium text-ink">
					<input
						type="checkbox"
						name="refusesPersonalEmail"
						data-testid="access-refuses-personal-email"
						defaultChecked={data.refusesPersonalEmail}
					/>
					{m.admin_access_refuses_personal_email()}
				</label>
				<span class="text-sm text-ink-muted">{m.admin_access_refuses_personal_email_hint()}</span>
			</div>

			<div class="grid gap-1">
				<label class="flex items-center gap-2 text-sm font-medium text-ink">
					<input
						type="checkbox"
						name="showsRestrictedAnswers"
						data-testid="access-shows-restricted-answers"
						defaultChecked={data.showsRestrictedAnswers}
					/>
					{m.admin_access_shows_restricted_answers()}
				</label>
				<span class="text-sm text-ink-muted">
					{m.admin_access_shows_restricted_answers_hint()}
				</span>
			</div>

			{#if form?.saved}
				<p data-testid="access-saved" class="text-sm text-ok">{m.admin_saved()}</p>
			{/if}

			<Button variant="primary" data-testid="access-save" class="justify-self-start">
				{m.admin_save()}
			</Button>
		</div>
	</Panel>
</form>
