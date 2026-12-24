<script lang="ts">
	import { onMount } from 'svelte';
	import { translationError } from '#lib/admin/form-failures.ts';
	import { filledLocales, readableSentence } from '#lib/admin/publishing.ts';
	import { completeness, removalOf, translatedLabels } from '#lib/admin/translated.ts';
	import { fromUtcInput, updateState, utcInputValue } from '#lib/admin/updates.ts';
	import { TRANSLATION_MAX } from '#lib/bounds.ts';
	import LocaleTabs from '#lib/components/admin/LocaleTabs.svelte';
	import StaleNotice from '#lib/components/admin/StaleNotice.svelte';
	import AddressPanel from '#lib/components/admin/editor/AddressPanel.svelte';
	import AnnouncedSubprocessors from '#lib/components/admin/editor/AnnouncedSubprocessors.svelte';
	import DeletePanel from '#lib/components/admin/editor/DeletePanel.svelte';
	import EditorShell from '#lib/components/admin/editor/EditorShell.svelte';
	import HistoryPanel from '#lib/components/admin/editor/HistoryPanel.svelte';
	import PublishPanel from '#lib/components/admin/editor/PublishPanel.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import Select from '#lib/components/ui/Select.svelte';
	import Textarea from '#lib/components/ui/Textarea.svelte';
	import { UPDATE_KINDS } from '#lib/content-types.ts';
	import { formatDay, formatMinute } from '#lib/format.ts';
	import { localizePath, readableIn } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { updateKindLabel } from '#lib/portal/words.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const formId = 'update-form';
	let dirty = $state(false);

	const translationFor = (locale: string) =>
		data.post.translations.find((translation) => translation.locale === locale) ?? null;

	const savedLocales = $derived(data.post.translations.map((translation) => translation.locale));
	const shownIn = $derived(readableIn(savedLocales, data.locales, data.defaultLocale));
	const contentState = $derived(updateState(data.post.publishedAt, data.now, shownIn));
	const stateDate = $derived(
		data.post.publishedAt ? formatMinute(data.post.publishedAt, data.locale) : ''
	);

	const live = $derived(contentState === 'published' || contentState === 'hidden');

	const nothing = () => '';
	const sentence = $derived(
		live
			? readableSentence(shownIn, data, {
					none: m.admin_update_not_shown,
					some: (inputs) => m.admin_update_live_partly({ ...inputs, date: stateDate }),
					all: (inputs) => m.admin_update_live({ ...inputs, date: stateDate })
				})
			: [
					contentState === 'scheduled'
						? m.admin_update_scheduled({ date: stateDate })
						: m.admin_update_draft(),
					readableSentence(shownIn, data, {
						none: m.admin_update_shown_none_later,
						some: m.admin_update_shown_partly_later,
						all: nothing
					}),
					data.mailOn ? m.admin_update_mail({ kind: updateKindLabel(data.post.kind) }) : ''
				]
					.filter(Boolean)
					.join(' ')
	);

	let typedDate = $state<string | null>(null);
	let typed = $state<Record<string, Record<string, string>>>({});
	$effect(() => {
		if (dirty) return;
		typedDate = null;
		typed = {};
	});
	const type = (locale: string, field: 'title' | 'body', value: string) => {
		typed[locale] = { ...typed[locale], [field]: value };
	};

	const dateAfterSave = $derived.by(() => {
		const date = new Date(fromUtcInput(typedDate ?? utcInputValue(data.post.publishedAt)) ?? NaN);
		return Number.isNaN(date.getTime()) ? null : date;
	});
	const liveAfterSave = $derived(
		dateAfterSave !== null &&
			dateAfterSave <= data.now &&
			readableIn(
				[...savedLocales, ...filledLocales(typed, ['title', 'body'])],
				data.locales,
				data.defaultLocale
			).length > 0
	);

	const withdraw = $derived(
		data.mailOn ? m.admin_update_withdraw_confirm_mail() : m.admin_update_withdraw_confirm()
	);
	const saveQuestion = $derived(
		!live || typedDate === null
			? null
			: dateAfterSave === null
				? withdraw
				: dateAfterSave > data.now && contentState === 'published'
					? m.admin_update_postpone_confirm()
					: null
	);

	let zone = $state('UTC');
	onMount(() => (zone = Intl.DateTimeFormat().resolvedOptions().timeZone));
	const localTime = $derived(
		zone !== 'UTC' && dateAfterSave
			? new Intl.DateTimeFormat(data.locale, {
					dateStyle: 'medium',
					timeStyle: 'short',
					timeZone: zone
				}).format(dateAfterSave)
			: ''
	);

	const announcedLabel = m.admin_announced_subprocessors();
	const fieldLabels = $derived({
		slug: m.admin_slug(),
		kind: m.admin_kind(),
		publishedAt: m.admin_update_published_at(),
		subprocessor: announcedLabel,
		...Object.fromEntries(
			data.subprocessors.map((item) => [`direction.${item.id}`, announcedLabel])
		),
		...translatedLabels(data.locales, { title: m.admin_title(), body: m.admin_body() })
	});

	const deleteText = $derived.by(() => {
		const name = data.breadcrumb;
		const parts = [
			contentState === 'scheduled'
				? m.admin_update_delete_confirm_scheduled({ name, date: stateDate })
				: contentState === 'published'
					? m.admin_update_delete_confirm_live({ name })
					: m.admin_update_delete_confirm({ name })
		];
		if (live && data.post.subprocessors.length > 0) {
			parts.push(m.admin_update_delete_announces());
		}
		parts.push(m.admin_update_delete_final());
		return parts.join(' ');
	});

	const dateError = $derived(form?.field === 'publishedAt' ? m.admin_error_invalid() : null);
</script>

<StaleNotice {form} />

<EditorShell
	title={data.breadcrumb}
	state={contentState}
	{stateDate}
	meta={updateKindLabel(data.post.kind)}
	portalHref={data.portalHref}
	{formId}
	removeTranslation
	action="?/save"
	version={data.post.updatedAt}
	{fieldLabels}
	saveLabel={liveAfterSave ? m.admin_save_and_publish_live() : m.admin_save()}
	{saveQuestion}
	bind:dirty
>
	{#snippet main()}
		<LocaleTabs
			locales={data.locales}
			initial={data.locale}
			refused={form}
			removal={removalOf(formId, data.breadcrumb)}
			completeness={(locale) => completeness(translationFor(locale), ['title', 'body'])}
		>
			{#snippet children(locale)}
				{@const saved = translationFor(locale)}
				<div class="grid gap-3">
					<Field
						label={m.admin_title()}
						errorTestId="translation-error-title-{locale}"
						error={translationError(form, 'title', locale)}
					>
						<Input
							heading
							data-testid="translation-title-{locale}"
							name="title.{locale}"
							value={saved?.title ?? ''}
							maxlength={TRANSLATION_MAX}
							placeholder={m.admin_placeholder_update_title()}
							oninput={(event) => type(locale, 'title', event.currentTarget.value)}
						/>
					</Field>

					<Field
						label={m.admin_body()}
						hint={m.admin_update_body_hint()}
						errorTestId="translation-error-body-{locale}"
						error={translationError(form, 'body', locale)}
					>
						<Textarea
							data-testid="translation-body-{locale}"
							name="body.{locale}"
							rows={8}
							maxlength={TRANSLATION_MAX}
							value={saved?.body ?? ''}
							oninput={(event) => type(locale, 'body', event.currentTarget.value)}
						/>
					</Field>

					<details class="rounded-lg border border-line" data-testid="update-preview-{locale}">
						<summary class="cursor-pointer px-3 py-2 text-sm text-ink-muted">
							{m.admin_update_preview()}
						</summary>
						<article class="grid gap-1 border-t border-line px-4 py-3">
							<p class="text-sm text-ink-muted">
								{formatDay(data.post.publishedAt ?? data.now, locale)}
								<span class="ml-2">{updateKindLabel(data.post.kind)}</span>
							</p>
							<h2 class="text-lg font-semibold text-ink">
								{typed[locale]?.title ?? saved?.title ?? ''}
							</h2>
							<p class="max-w-[62ch] whitespace-pre-line text-ink">
								{typed[locale]?.body ?? saved?.body ?? ''}
							</p>
						</article>
					</details>
				</div>
			{/snippet}
		</LocaleTabs>

		<Panel title={m.admin_announced_subprocessors()}>
			<div class="grid gap-3">
				<p class="text-sm text-ink-muted">{m.admin_update_announces_hint()}</p>
				{#if form?.field === 'subprocessors'}
					<p role="alert" class="text-sm text-danger" data-testid="announces-error">
						{m.admin_error_invalid()}
					</p>
				{/if}
				<AnnouncedSubprocessors
					options={data.subprocessors}
					selected={data.post.subprocessors}
					createHref={localizePath('/admin/subprocessors/new', data.locale)}
				/>
			</div>
		</Panel>
	{/snippet}

	{#snippet rail()}
		<PublishPanel
			{sentence}
			publishing={contentState === 'draft'}
			label={contentState === 'draft'
				? m.admin_update_publish_now()
				: contentState === 'scheduled'
					? m.admin_update_unschedule()
					: null}
			question={live ? withdraw : null}
			disabled={dirty}
			expectedUpdatedAt={data.post.updatedAt.toISOString()}
		/>

		<Panel title={m.admin_rail_classification()}>
			<div class="grid gap-4">
				<Field label={m.admin_kind()}>
					<Select data-testid="update-kind" name="kind" form={formId} class="w-full">
						{#each UPDATE_KINDS as kind (kind)}
							<option value={kind} selected={kind === data.post.kind}>
								{updateKindLabel(kind)}
							</option>
						{/each}
					</Select>
				</Field>

				<Field
					label={m.admin_update_published_at()}
					hint={m.admin_update_published_at_hint()}
					error={dateError}
				>
					<Input
						type="datetime-local"
						name="publishedAt"
						form={formId}
						data-testid="update-published-at"
						value={utcInputValue(data.post.publishedAt)}
						oninput={(event) => (typedDate = event.currentTarget.value)}
					/>
				</Field>
				{#if localTime}
					<p class="-mt-2 text-sm text-ink-muted" data-testid="update-local-time">
						{m.admin_update_local_time({ time: localTime })}
					</p>
				{/if}
				{#if live && data.mailOn}
					<p class="-mt-2 text-sm text-ink-muted" data-testid="update-mail-again">
						{m.admin_update_mail_again()}
					</p>
				{/if}
			</div>
		</Panel>

		<AddressPanel
			url={data.address}
			value={data.post.slug}
			{form}
			published={data.post.publishedAt !== null}
			{formId}
		/>

		<HistoryPanel entries={data.history} subject={{ type: 'update_post', id: data.post.id }} />

		<DeletePanel label={m.admin_delete()} confirmText={deleteText} />
	{/snippet}
</EditorShell>
