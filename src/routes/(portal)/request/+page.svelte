<script lang="ts">
	import { enhance } from '$app/forms';
	import Seo from '$lib/components/portal/Seo.svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import Field from '$lib/components/ui/Field.svelte';
	import Input from '$lib/components/ui/Input.svelte';
	import PageHeader from '$lib/components/ui/PageHeader.svelte';
	import Textarea from '$lib/components/ui/Textarea.svelte';
	import { m } from '$lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	// A label per tier rather than one interpolated message: a tier's slug is a
	// database value, and rendering it inside German copy would leave an English
	// word in the sentence.
	const TIER_LABEL: Record<string, () => string> = {
		request: () => m.request_tier_request(),
		nda: () => m.request_tier_nda()
	};
</script>

<Seo
	baseUrl={data.baseUrl}
	title={m.request_title()}
	description={m.request_intro()}
	siteName={data.branding.organizationName}
	locale={data.locale}
	locales={data.locales}
	defaultLocale={data.defaultLocale}
	noindex
/>

{#snippet resumeForm()}
	<section class="max-w-xl space-y-4 border-t border-line pt-6">
		<div>
			<h2 class="text-xl font-medium">{m.resume_heading()}</h2>
			<p class="mt-1 max-w-prose text-base text-ink-muted">{m.resume_intro()}</p>
		</div>

		<form method="POST" action="?/resume" use:enhance class="space-y-4">
			<Field
				label={m.resume_email()}
				error={form?.resumeField === 'email' ? m.resume_error_email() : null}
			>
				<Input name="email" type="email" required autocomplete="email" data-testid="resume-email" />
			</Field>

			{#if form?.resumeField === 'throttled'}
				<p data-testid="resume-throttled" class="text-base text-danger">
					{m.resume_error_throttled()}
				</p>
			{/if}

			<Button type="submit" variant="secondary" data-testid="resume-send">{m.resume_send()}</Button>
		</form>
	</section>
{/snippet}

{#if form?.submitted}
	<PageHeader size="lg" title={m.request_submitted_title()} />
	<p data-testid="request-submitted" class="max-w-prose">
		{m.request_submitted_body()}
	</p>
{:else if form?.resumed}
	<PageHeader size="lg" title={m.resume_submitted_title()} />
	<p data-testid="resume-submitted" class="max-w-prose">
		{m.resume_submitted_body()}
	</p>
{:else}
	{#if data.resume}
		<!--
			Arrived here from the /access redirect, so lead with the account of what
			happened and with the form that fixes it. Filing a second request is the
			answer to a different question, and it is still below.
		-->
		<PageHeader size="lg" title={m.resume_notice_title()} />
		<p data-testid="resume-notice" class="max-w-prose">{m.resume_notice_body()}</p>

		{@render resumeForm()}

		<h2 class="mt-10 text-xl font-medium">{m.request_title()}</h2>
		<p class="mt-1 max-w-prose text-base text-ink-muted">{m.request_intro()}</p>
	{:else}
		<PageHeader size="lg" title={m.request_title()} description={m.request_intro()} />
	{/if}

	<form method="POST" action="?/request" use:enhance class="max-w-xl space-y-4">
		<Field
			label={m.request_email()}
			error={form?.field === 'email' ? m.request_error_email() : null}
		>
			<Input name="email" type="email" required autocomplete="email" data-testid="request-email" />
		</Field>

		<Field
			label={m.request_name()}
			error={form?.field === 'name' ? m.request_error_required() : null}
		>
			<Input name="name" required autocomplete="name" />
		</Field>

		<Field
			label={m.request_company()}
			error={form?.field === 'company' ? m.request_error_required() : null}
		>
			<Input name="company" required autocomplete="organization" />
		</Field>

		<Field label={m.request_justification()}>
			<Textarea name="justification" rows={3} />
		</Field>

		<fieldset>
			<legend class="mb-2 text-base font-medium">{m.request_documents()}</legend>

			{#each data.tiers as tier (tier)}
				<label class="mb-2 flex items-center gap-2">
					<!-- No checkbox primitive: `Input` carries a text field's border and
					     padding, which a checkbox must not have. `accent-accent` is the
					     one thing a native checkbox lets us colour. -->
					<input
						data-testid="request-tier-{tier}"
						type="checkbox"
						name="tiers"
						value={tier}
						class="accent-accent"
					/>
					<span>
						{TIER_LABEL[tier]?.() ?? tier}
						{#if tier === 'nda'}
							<span data-testid="request-tier-nda-agreement" class="text-base text-ink-muted">
								— {m.request_requires_agreement()}
							</span>
						{/if}
					</span>
				</label>
			{/each}

			{#each data.documents as doc (doc.id)}
				<label class="flex items-center gap-2">
					<input type="checkbox" name="documentIds" value={doc.id} class="accent-accent" />
					<span>
						{doc.title}
						{#if doc.requiresAgreement}
							<span
								data-testid="request-document-agreement-{doc.slug}"
								class="text-base text-ink-muted"
							>
								— {m.request_requires_agreement()}
							</span>
						{/if}
					</span>
				</label>
			{:else}
				<p class="text-base text-ink-muted">{m.request_none_available()}</p>
			{/each}

			{#if form?.field === 'throttled'}
				<p class="mt-2 text-base text-danger">{m.request_error_throttled()}</p>
			{/if}
		</fieldset>

		<Button type="submit" variant="primary" data-testid="request-submit"
			>{m.request_submit()}</Button
		>
	</form>

	{#if !data.resume}
		{@render resumeForm()}
	{/if}
{/if}
