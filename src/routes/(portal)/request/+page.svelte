<script lang="ts">
	import MailOffNotice from '#lib/components/portal/MailOffNotice.svelte';
	import RequestForm from '#lib/components/portal/RequestForm.svelte';
	import RequestSubmitted from '#lib/components/portal/RequestSubmitted.svelte';
	import ResumeForm from '#lib/components/portal/ResumeForm.svelte';
	import Seo from '#lib/components/portal/Seo.svelte';
	import StepsPanel from '#lib/components/portal/StepsPanel.svelte';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	let requestPath = $derived(localizePath('/request', data.locale));

	let lifetime = $derived(
		data.linkTtlMinutes >= 60 && data.linkTtlMinutes % 60 === 0
			? m.portal_request_hours({ count: data.linkTtlMinutes / 60 })
			: m.portal_request_minutes({ count: data.linkTtlMinutes })
	);

	let retry = $derived(m.portal_request_help_retry({ link: '\u0001' }).split('\u0001'));

	let refused = $derived(form?.field !== undefined ? form : null);
	let resumeRefused = $derived(form?.resumeField ?? null);

	function steps(sent: boolean) {
		return [
			{
				title: sent ? m.portal_request_step_sent() : m.portal_request_step_send(),
				state: sent ? ('done' as const) : ('current' as const)
			},
			{
				title: m.portal_request_step_confirm(),
				detail: m.portal_request_step_confirm_detail({ lifetime }),
				state: sent ? ('current' as const) : ('later' as const)
			},
			{
				title: m.portal_request_step_review(),
				// Promise nothing: a request that a rule declines is never emailed a decision.
				detail:
					data.responseDays === null
						? undefined
						: m.portal_request_step_review_days({ count: data.responseDays }),
				state: 'later' as const,
				'data-testid': 'request-step-review'
			},
			{
				title: m.portal_request_step_download(),
				detail: m.portal_request_step_download_detail({ count: data.grantDays }),
				state: 'later' as const
			}
		];
	}

	const LAYOUT =
		'grid items-start gap-12 pt-4 min-[900px]:grid-cols-[minmax(0,1fr)_minmax(0,360px)] min-[900px]:gap-[72px]';
</script>

<Seo
	baseUrl={data.baseUrl}
	title={m.portal_request_title()}
	description={data.mailOff ? m.portal_mail_off() : m.portal_request_description()}
	siteName={data.branding.organizationName}
	locale={data.locale}
	locales={data.locales}
	defaultLocale={data.defaultLocale}
/>

{#snippet spamHelp()}
	<li>
		{m.portal_request_help_spam()}
		{#if data.senderAddress}{m.portal_request_help_sender({ from: data.senderAddress })}{/if}
	</li>
{/snippet}

{#if form?.submitted}
	<div class={LAYOUT}>
		<div>
			<RequestSubmitted
				data-testid="request-submitted"
				helpTestid="request-help"
				address={form.email}
				{lifetime}
				body={m.portal_request_inbox_body}
				mailOff={data.mailOff}
				contactEmail={data.branding.contactEmail}
			>
				{@render spamHelp()}
				<li>
					{retry[0]}<a href={requestPath} class="p-link">
						{m.portal_request_help_retry_link()}
					</a>{retry[1]}
				</li>
			</RequestSubmitted>
		</div>
		<StepsPanel
			data-testid="request-steps"
			title={m.portal_request_steps_title()}
			steps={steps(true)}
		/>
	</div>
{:else if form?.resumed}
	<RequestSubmitted
		data-testid="resume-submitted"
		helpTestid="resume-help"
		address={form.email}
		{lifetime}
		body={m.portal_request_resume_inbox_body}
		mailOff={data.mailOff}
		contactEmail={data.branding.contactEmail}
	>
		{@render spamHelp()}
		<li>
			{m.portal_request_help_typos()}
			<a href="{requestPath}#resume" class="p-link">{m.portal_request_help_try_again()}</a>
		</li>
	</RequestSubmitted>
{:else if data.mailOff}
	<header class="max-w-[620px]">
		<h1 class="max-w-[18ch] p-title text-balance">{m.portal_request_title()}</h1>
		<div class="mt-4"><MailOffNotice contactEmail={data.branding.contactEmail} /></div>
	</header>
{:else}
	<div class={LAYOUT}>
		<div class="grid gap-14">
			{#if data.resume}
				<div class="grid gap-8">
					<header>
						<h1 class="max-w-[18ch] p-title text-balance">{m.resume_notice_title()}</h1>
						<p data-testid="resume-notice" class="mt-4 max-w-[50ch] p-lead text-ink-muted">
							{m.resume_notice_body()}
						</p>
					</header>
					<ResumeForm refusedField={resumeRefused} />
				</div>
				<header class="-mb-2 border-t border-line pt-10">
					<h2 class="p-section">{m.portal_request_title()}</h2>
				</header>
			{:else}
				<header class="-mb-2">
					<h1 class="max-w-[18ch] p-title text-balance">{m.portal_request_title()}</h1>
				</header>
			{/if}

			<RequestForm
				documents={data.documents}
				preselected={data.preselected}
				{refused}
				refusesPersonalEmail={data.refusesPersonalEmail}
				privacyUrl={data.branding.privacyUrl}
			/>
		</div>

		<div class="grid gap-5">
			<StepsPanel
				data-testid="request-steps"
				title={m.portal_request_steps_title()}
				steps={steps(false)}
			/>
			{#if !data.resume}
				<p class="px-1 p-small text-ink-muted">
					{m.portal_request_again()}
					<a href="#resume" class="p-link">{m.portal_request_again_link()}</a>
				</p>
			{/if}
		</div>
	</div>

	{#if !data.resume}
		<div class={LAYOUT}>
			<ResumeForm refusedField={resumeRefused} class="mt-14 border-t border-line pt-8" />
		</div>
	{/if}
{/if}
