<script lang="ts">
	import ContactSentence from '#lib/components/portal/ContactSentence.svelte';
	import Seo from '#lib/components/portal/Seo.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	let requestHref = $derived(localizePath('/request', data.locale));
</script>

<Seo
	baseUrl={data.baseUrl}
	title={data.confirming ? m.portal_verify_title() : m.portal_verify_sign_in_title()}
	description={m.portal_verify_why()}
	siteName={data.branding.organizationName}
	locale={data.locale}
	locales={data.locales}
	defaultLocale={data.defaultLocale}
	noindex
/>

<div class="max-w-[620px] pt-4">
	{#if form?.failed}
		<section data-testid="verify-failed" aria-labelledby="verify-failed-title">
			<h1 id="verify-failed-title" class="p-title">{m.portal_verify_failed_title()}</h1>
			<p class="mt-4 p-lead text-ink-muted">{m.portal_verify_failed_body()}</p>
			<ul class="mt-8 grid gap-3 border-t border-line pt-6">
				<li>
					{m.portal_verify_failed_resume_lead()}
					<a href="{requestHref}#resume" data-testid="verify-failed-resume" class="p-link">
						{m.portal_verify_failed_resume()}
					</a>
				</li>
				{#if data.hasGatedDocuments}
					<li>
						<a href={requestHref} data-testid="verify-failed-new" class="p-link">
							{m.portal_verify_failed_new()}
						</a>
					</li>
				{:else if data.branding.contactEmail}
					<li data-testid="verify-failed-contact">
						<ContactSentence email={data.branding.contactEmail} />
					</li>
				{/if}
			</ul>
		</section>
	{:else}
		<h1 class="p-title text-balance">
			{data.confirming ? m.portal_verify_title() : m.portal_verify_sign_in_title()}
		</h1>
		<p class="mt-4 p-lead text-ink-muted">{m.portal_verify_why()}</p>
		<form method="POST" class="mt-8">
			<input type="hidden" name="token" value={data.token} />
			<Button type="submit" variant="action" data-testid="verify-confirm">
				{data.confirming ? m.portal_verify_confirm() : m.portal_verify_sign_in()}
			</Button>
		</form>
	{/if}
</div>
