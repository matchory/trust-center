<script lang="ts">
	import { nameOf } from '#lib/admin/names.ts';
	import { enhance } from '$app/forms';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import AgreementBody from '#lib/components/AgreementBody.svelte';
	import Badge from '#lib/components/ui/Badge.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import MarkdownEditor from '#lib/components/admin/MarkdownEditor.svelte';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	let immutable = $derived(data.version.firstAcceptedAt !== null);

	// One handle per locale so an import result can be pushed into the right
	// editor. `bind:this` on a keyed each is how a parent reaches a child
	// instance in runes mode; the record is state so the binding survives a
	// form action's data invalidation.
	let editors: Record<string, { setMarkdown: (markdown: string) => void }> = $state({});

	$effect(() => {
		const imported = form && 'imported' in form ? form.imported : null;
		if (imported) editors[imported.locale]?.setMarkdown(imported.markdown);
	});
</script>

<PageHeader
	title={m.admin_agreement_version_heading({ version: data.version.version })}
	back={{
		href: localizePath(`/admin/agreements/${data.template.id}`, data.locale),
		label: nameOf(data.template.names, data.locale, data.defaultLocale) ?? data.template.slug
	}}
/>

<!-- Any of the page's forms refused because the version changed since this
     page loaded: a person's edit, or their agent's, landed first. -->
{#if form?.message === 'stale'}
	<p role="alert" data-testid="stale-edit" class="mb-4 text-sm text-danger">
		{m.admin_error_stale()}
	</p>
{/if}

<section class="mb-6">
	<Panel>
		<div class="text-sm">
			{#if data.version.retiredAt}
				<Badge tone="neutral" data-testid="version-status">{m.admin_agreement_retired()}</Badge>
			{:else if data.version.effectiveFrom}
				<Badge tone="ok" data-testid="version-status">
					{m.admin_agreement_effective({ version: data.version.version })}
				</Badge>
			{:else}
				<Badge tone="warn" data-testid="version-status">{m.admin_agreement_draft()}</Badge>
			{/if}
			{#if immutable}
				<p class="mt-1 text-warn">{m.admin_agreement_version_immutable()}</p>
			{/if}
		</div>
	</Panel>
</section>

<form method="POST" action="?/saveBody" use:enhance={guardSubmit} class="mb-6 grid gap-6">
	<input type="hidden" name="expectedUpdatedAt" value={data.version.updatedAt.toISOString()} />
	<Panel>
		<div class="grid gap-6">
			{#each data.locales as locale (locale)}
				<div>
					<div class="mb-3 flex flex-wrap items-center gap-2 text-sm">
						<label for="import-{locale}">{m.admin_agreement_import()}</label>
						<input
							id="import-{locale}"
							data-testid="import-file-{locale}"
							form="import-form-{locale}"
							type="file"
							name="file"
							accept=".pdf,.docx"
							disabled={immutable}
						/>
						<Button
							data-testid="import-submit-{locale}"
							form="import-form-{locale}"
							disabled={immutable}
						>
							{m.admin_agreement_import_submit()}
						</Button>
					</div>

					<Field label={`${m.admin_agreement_body()} (${locale})`}>
						<MarkdownEditor
							bind:this={editors[locale]}
							name="body.{locale}"
							testId="body-{locale}"
							value={data.bodies[locale]?.bodyMd ?? ''}
							readonly={immutable}
						/>
					</Field>

					{#if form && 'imported' in form && form.imported?.locale === locale && form.imported.dropped.length > 0}
						<p data-testid="import-dropped-{locale}" class="mt-2 text-sm text-warn">
							{m.admin_agreement_import_dropped({ types: form.imported.dropped.join(', ') })}
						</p>
					{/if}

					{#if data.bodies[locale]}
						<div class="mt-2 rounded border border-line border-dashed p-3">
							<h3 class="text-sm font-medium text-ink-muted">
								{m.admin_agreement_preview()}
							</h3>
							<AgreementBody root={data.bodies[locale].root} />
						</div>
					{/if}
				</div>
			{/each}

			{#if form?.field === 'body'}
				{#if form.message === 'immutable'}
					<p class="text-sm text-warn">{m.admin_agreement_version_immutable()}</p>
				{:else if form.message === 'too-long'}
					<p data-testid="body-too-long" class="text-sm text-danger">
						{m.admin_agreement_body_too_long({ locale: form.locale ?? '' })}
					</p>
				{:else}
					<p data-testid="body-not-in-subset" class="text-sm text-danger">
						{m.admin_agreement_body_not_in_subset({ nodeType: form.message ?? '' })}
					</p>
				{/if}
			{/if}

			{#if form?.field === 'import'}
				{#if form.message === 'immutable'}
					<p class="text-sm text-warn">{m.admin_agreement_version_immutable()}</p>
				{:else if form.message === 'no-text'}
					<p data-testid="import-error" class="text-sm text-danger">
						{m.admin_agreement_import_no_text()}
					</p>
				{:else}
					<p data-testid="import-error" class="text-sm text-danger">
						{m.admin_agreement_import_failed({ reason: form.message ?? '' })}
					</p>
				{/if}
			{/if}

			<Button data-testid="version-save" class="justify-self-start">
				{m.admin_save()}
			</Button>
		</div>
	</Panel>
</form>

<!--
	One bare form per locale for the import controls to post to. They cannot sit
	inside the `saveBody` form — nested forms are invalid HTML and the browser
	drops the inner one — so the controls reach them by `form=` instead. Its id
	is not the file input's: `form=` resolves against every element id, so a form
	sharing an id with the input would silently associate the button with
	nothing, and the button would do nothing at all when clicked.
-->
{#each data.locales as locale (locale)}
	<form
		id="import-form-{locale}"
		method="POST"
		action="?/import"
		enctype="multipart/form-data"
		use:enhance={guardSubmit}
	>
		<input type="hidden" name="locale" value={locale} />
	</form>
{/each}

<form method="POST" action="?/publish" use:enhance={guardSubmit}>
	<input type="hidden" name="expectedUpdatedAt" value={data.version.updatedAt.toISOString()} />
	<Button variant="primary" data-testid="version-publish">
		{m.admin_agreement_publish()}
	</Button>
</form>

{#if form?.field === 'publish'}
	{#if form.message === 'incomplete'}
		<p data-testid="version-incomplete" class="mt-3 text-sm text-danger">
			{m.admin_agreement_version_incomplete()}
		</p>
	{:else if form.message === 'already-published'}
		<p data-testid="version-already-published" class="mt-3 text-sm text-danger">
			{m.admin_agreement_version_already_published()}
		</p>
	{/if}
{/if}

{#if data.version.effectiveFrom && !data.version.retiredAt}
	<section class="mt-8">
		<Panel>
			<p class="mb-3 text-sm text-ink-muted">{m.admin_agreement_version_retire_hint()}</p>
			<form method="POST" action="?/retire" use:enhance={guardSubmit}>
				<input
					type="hidden"
					name="expectedUpdatedAt"
					value={data.version.updatedAt.toISOString()}
				/>
				<Button
					variant="danger"
					data-testid="version-retire"
					onclick={(event) => {
						const question = m.admin_agreement_version_retire_confirm({
							version: data.version.version
						});
						if (!confirm(question)) event.preventDefault();
					}}
				>
					{m.admin_agreement_version_retire()}
				</Button>
			</form>
		</Panel>
	</section>
{/if}

{#if form?.field === 'retire' && form.message === 'not-published'}
	<p data-testid="version-retire-not-published" class="mt-3 text-sm text-danger">
		{m.admin_agreement_version_retire_not_published()}
	</p>
{/if}
