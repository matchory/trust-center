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

	// Whole hours read as hours; anything else stays in minutes rather than
	// being rounded into a promise the link does not keep.
	let lifetime = $derived(
		data.linkTtlMinutes >= 60 && data.linkTtlMinutes % 60 === 0
			? m.portal_request_hours({ count: data.linkTtlMinutes / 60 })
			: m.portal_request_minutes({ count: data.linkTtlMinutes })
	);

	// Kit types `form` as every action's result with the others' keys optional,
	// so the refusal is told apart by its own key having a value.
	// The link sits inside the sentence, wherever the language puts it.
	let retry = $derived(m.portal_request_help_retry({ link: '\u0001' }).split('\u0001'));

	let refused = $derived(form?.field !== undefined ? form : null);
	let contact = $derived(m.portal_access_nothing_contact({ email: '\u0001' }).split('\u0001'));
	let resumeRefused = $derived(form?.resumeField ?? null);

	// Spec §6.9: every duration here is a configured value, and the review step
	// names a time only when the operator has set one.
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
				// No time set, no line: "we email you when it is decided" would be false
				// for a request a rule declines at verification, which mails nobody.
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

	// The form and the panel side by side from 900px, the panel level with the
	// top of the page's own content (P2). Narrower, the panel follows the form:
	// the form is the task.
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
			<!-- "If … can receive mail" is deliberate: this page must not say
			     whether the address is known (spec §6.9). -->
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
				<!-- Sending again, not the resume form: that form helps only an address
				     confirmed before, and a first request has confirmed nothing. -->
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
	<!-- No steps panel: a returning visitor is signing back in, not starting
	     the request the panel walks through. -->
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
	<!-- No mail server: every step after the form is a link by email, and an
	     unconfirmed request never reaches the console. A form that cannot lead
	     anywhere is not offered; the notice says why and whom to write to. -->
	<header class="max-w-[620px]">
		<h1 class="max-w-[18ch] p-title text-balance">{m.portal_request_title()}</h1>
		<div class="mt-4"><MailOffNotice contactEmail={data.branding.contactEmail} /></div>
	</header>
{:else}
	<div class={LAYOUT}>
		<div class="grid gap-14">
			{#if data.resume}
				<!--
					Arrived here from the /access redirect, so lead with the account of
					what happened and with the form that fixes it. Filing a second
					request is the answer to a different question, and it is still below.
				-->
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

			{#if data.documents.length > 0}
				<RequestForm
					documents={data.documents}
					preselected={data.preselected}
					{refused}
					refusesPersonalEmail={data.refusesPersonalEmail}
					privacyUrl={data.branding.privacyUrl}
				/>
			{:else}
				<!-- Nothing gated is published, so a request would be filed, confirmed
				     and approved for nothing. The sign-in form below still serves
				     anybody who already holds an invitation or a grant. -->
				<div data-testid="request-none" class="grid gap-3">
					<p class="max-w-[56ch] p-lead text-ink-muted">{m.portal_request_none_body()}</p>
					{#if data.branding.contactEmail}
						<p class="p-small text-ink-muted">
							{contact[0]}<a href="mailto:{data.branding.contactEmail}" class="p-link">
								{data.branding.contactEmail}
							</a>{contact[1]}
						</p>
					{/if}
				</div>
			{/if}
		</div>

		{#if data.documents.length > 0}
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
		{/if}
	</div>

	{#if !data.resume}
		<!-- After the panel, not inside the form's column: narrow, the order is
		     the form, what happens next, then this. Wide, the same grid keeps it
		     under the form. -->
		<div class={LAYOUT}>
			<ResumeForm refusedField={resumeRefused} class="mt-14 border-t border-line pt-8" />
		</div>
	{/if}
{/if}
