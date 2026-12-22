<script lang="ts">
	import Seo from '#lib/components/portal/Seo.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	let requestHref = $derived(localizePath('/request', data.locale));
	let contact = $derived(m.portal_access_nothing_contact({ email: '\u0001' }).split('\u0001'));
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
		<!-- One outcome for an expired, used, unknown or throttled link, and it
		     says which of them none of the time (spec §6.9). The first way out is
		     the resume form, which helps anybody who has confirmed an address
		     before; somebody who never did needs the request form itself. -->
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
				<!-- A new request only while there is something to request; otherwise
				     the one other way on is a person. -->
				{#if data.hasGatedDocuments}
					<li>
						<a href={requestHref} data-testid="verify-failed-new" class="p-link">
							{m.portal_verify_failed_new()}
						</a>
					</li>
				{:else if data.branding.contactEmail}
					<li data-testid="verify-failed-contact">
						{contact[0]}<a href="mailto:{data.branding.contactEmail}" class="p-link">
							{data.branding.contactEmail}
						</a>{contact[1]}
					</li>
				{/if}
			</ul>
		</section>
	{:else}
		<h1 class="p-title text-balance">
			{data.confirming ? m.portal_verify_title() : m.portal_verify_sign_in_title()}
		</h1>
		<p class="mt-4 p-lead text-ink-muted">{m.portal_verify_why()}</p>
		<!-- POST, not GET: a link scanner following the URL must not be able to
		     consume the token before the person reading the mail does. -->
		<form method="POST" class="mt-8">
			<input type="hidden" name="token" value={data.token} />
			<Button type="submit" variant="action" data-testid="verify-confirm">
				{data.confirming ? m.portal_verify_confirm() : m.portal_verify_sign_in()}
			</Button>
		</form>
	{/if}
</div>
