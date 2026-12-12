<script lang="ts">
	import { enhance } from '$app/forms';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import Badge from '#lib/components/ui/Badge.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Textarea from '#lib/components/ui/Textarea.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

<PageHeader
	title={data.template.names[data.locale] ??
		data.template.names[data.defaultLocale] ??
		data.template.slug}
	back={{ href: localizePath('/admin/agreements', data.locale), label: m.nav_agreements() }}
/>

<!-- Any of the page's forms refused because the agreement changed since this
     page loaded: a person's edit, or their agent's, landed first. -->
{#if form?.message === 'stale'}
	<p role="alert" data-testid="stale-edit" class="mb-4 text-sm text-danger">
		{m.admin_error_stale()}
	</p>
{/if}

<section class="mb-8">
	<Panel>
		<div class="text-sm">
			{#if data.template.effectiveVersionNumber !== null}
				<Badge tone="ok" data-testid="agreement-effective-version">
					{m.admin_agreement_effective({ version: data.template.effectiveVersionNumber })}
				</Badge>
			{:else}
				<Badge tone="warn" data-testid="agreement-no-effective-version">
					{m.admin_agreement_no_effective_version()}
				</Badge>
				{#if data.template.blockedLocales.length > 0}
					<p class="mt-1 text-ink-muted">
						{m.admin_agreement_blocked_locales({
							locales: data.template.blockedLocales.join(', ')
						})}
					</p>
				{/if}
			{/if}
		</div>
	</Panel>
</section>

<form method="POST" action="?/saveMeta" use:enhance={guardSubmit} class="mb-8 grid gap-3">
	<input type="hidden" name="expectedUpdatedAt" value={data.template.updatedAt.toISOString()} />
	<Panel>
		<div class="grid gap-3">
			<Field
				label={m.admin_agreement_slug()}
				hint={m.admin_slug_hint()}
				error={form?.field === 'slug'
					? form.message === 'duplicate'
						? m.admin_error_slug_taken()
						: m.admin_error_slug()
					: null}
			>
				<Input name="slug" value={data.template.slug} required class="font-mono" />
			</Field>
			<Button class="justify-self-start">{m.admin_save()}</Button>
		</div>
	</Panel>
</form>

<form method="POST" action="?/saveTranslations" use:enhance={guardSubmit} class="mb-8 grid gap-3">
	<input type="hidden" name="expectedUpdatedAt" value={data.template.updatedAt.toISOString()} />
	<Panel>
		<div class="grid gap-3">
			{#each data.locales as locale (locale)}
				<Field label={`${m.admin_agreement_name()} (${locale})`}>
					<Input
						data-testid="agreement-name-{locale}"
						name="name.{locale}"
						value={data.template.names[locale] ?? ''}
						placeholder={m.admin_not_translated()}
					/>
				</Field>
				<!-- Under the name: a description needs one, so its locale is refused, not dropped. -->
				{#if form?.field === 'name' && form?.locale === locale}
					<p data-testid="agreement-name-required-{locale}" class="text-sm text-danger">
						{m.admin_error_required()}
					</p>
				{/if}
				<Field label={`${m.admin_agreement_description()} (${locale})`}>
					<Textarea
						data-testid="agreement-description-{locale}"
						name="description.{locale}"
						rows={2}
						value={data.template.descriptions[locale] ?? ''}
					/>
				</Field>
			{/each}
			<Button data-testid="agreement-save-translations" class="justify-self-start">
				{m.admin_save()}
			</Button>
		</div>
	</Panel>
</form>

<section class="mb-8">
	<Panel title={m.admin_agreement_versions()}>
		{#snippet actions()}
			<form method="POST" action="?/createVersion" use:enhance={guardSubmit}>
				<Button data-testid="agreement-new-version">
					{m.admin_agreement_new_version()}
				</Button>
			</form>
		{/snippet}
		{#if data.template.versions.length > 0}
			<ul class="divide-y text-sm">
				{#each data.template.versions as version (version.id)}
					<li class="flex flex-wrap items-center gap-3 py-2">
						<a
							href={localizePath(
								`/admin/agreements/${data.template.id}/versions/${version.id}`,
								data.locale
							)}
							data-testid="version-{version.version}"
							class="font-mono underline underline-offset-4"
						>
							v{version.version}
						</a>
						<span class="text-ink-muted">{version.locales.join(', ') || '—'}</span>
						{#if version.retiredAt}
							<Badge tone="neutral">{m.admin_agreement_retired()}</Badge>
						{:else if version.effectiveFrom}
							<Badge tone="ok">{m.admin_agreement_effective({ version: version.version })}</Badge>
						{:else}
							<Badge tone="warn">{m.admin_agreement_draft()}</Badge>
						{/if}
					</li>
				{/each}
			</ul>
		{/if}
	</Panel>
</section>
