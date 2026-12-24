<script lang="ts">
	import { PAGE_HEADER, PAGE_LEAD } from '#lib/components/portal/styles.ts';
	import CircleAlert from '@lucide/svelte/icons/circle-alert';
	import { enhance } from '$app/forms';
	import Seo from '#lib/components/portal/Seo.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

<Seo
	baseUrl={data.baseUrl}
	title={m.confirm_title()}
	description={m.confirm_intro()}
	siteName={data.branding.organizationName}
	locale={data.locale}
	locales={data.locales}
	defaultLocale={data.defaultLocale}
	noindex
/>

{#if form?.confirmed}
	<header class={PAGE_HEADER}>
		<h1 class="p-title">{m.confirm_done_title()}</h1>
		<p data-testid="confirm-done" class={PAGE_LEAD}>
			{m.confirm_done_body()}
		</p>
	</header>
{:else}
	<header class={PAGE_HEADER}>
		<h1 class="p-title">{m.confirm_title()}</h1>
		<p class={PAGE_LEAD}>{m.confirm_intro()}</p>
	</header>

	{#if form?.expired}
		<p data-testid="confirm-expired" class="mb-6 flex items-center gap-1.5 text-danger">
			<CircleAlert size={18} class="shrink-0" aria-hidden="true" />
			<span>
				{m.confirm_expired()}
				<a href={localizePath('/subscribe', data.locale)} class="p-link">
					{m.portal_subscribe_expired_link()}
				</a>
			</span>
		</p>
	{/if}

	<form method="POST" use:enhance class="mb-12">
		<input type="hidden" name="token" value={data.token} />
		<Button type="submit" variant="action" data-testid="confirm-submit">
			{m.portal_subscribe_confirm_button()}
		</Button>
	</form>
{/if}
