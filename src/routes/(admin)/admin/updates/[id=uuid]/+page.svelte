<script lang="ts">
	import { onMount } from 'svelte';
	import { enhance } from '$app/forms';
	import { textError } from '#lib/admin/form-failures.ts';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import { fromUtcInput, updateShownIn, updateState, utcInputValue } from '#lib/admin/updates.ts';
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
	import FieldControl from '#lib/components/ui/FieldControl.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import Select from '#lib/components/ui/Select.svelte';
	import Textarea from '#lib/components/ui/Textarea.svelte';
	import { UPDATE_KINDS } from '#lib/content-types.ts';
	import { formatDay, formatMinute } from '#lib/format.ts';
	import { endonym, languageName, localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { PORTAL_CACHE_SECONDS } from '#lib/portal/cache.ts';
	import { updateKindLabel } from '#lib/portal/words.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const formId = 'update-form';
	let dirty = $state(false);

	const translationFor = (locale: string) =>
		data.post.translations.find((translation) => translation.locale === locale) ?? null;

	const completenessFor = (locale: string) => {
		const translation = translationFor(locale);
		const fields = [translation?.title, translation?.body];
		return { missing: fields.filter((field) => !field).length, total: fields.length };
	};

	const savedLocales = $derived(data.post.translations.map((translation) => translation.locale));
	const shownIn = $derived(updateShownIn(savedLocales, data.locales, data.defaultLocale));
	const contentState = $derived(updateState(data.post.publishedAt, data.now, shownIn));
	const stateDate = $derived(
		data.post.publishedAt ? formatMinute(data.post.publishedAt, data.locale) : ''
	);

	const languages = (locales: readonly string[]) =>
		new Intl.ListFormat(data.locale, { type: 'conjunction' }).format(
			locales.map((locale) => languageName(locale, data.locale))
		);

	const sentence = $derived.by(() => {
		const language = languageName(data.defaultLocale, data.locale);
		const kind = updateKindLabel(data.post.kind);
		if (contentState === 'published') {
			return shownIn.length < data.locales.length
				? m.admin_update_live_partly({ date: stateDate, languages: languages(shownIn), language })
				: m.admin_update_live({ date: stateDate, seconds: PORTAL_CACHE_SECONDS });
		}
		if (contentState === 'hidden') return m.admin_update_not_shown({ language });
		// Not out yet: what it is now, what the portal will show of it, and
		// who may hear of it, each said only where it holds.
		const parts = [
			contentState === 'scheduled'
				? m.admin_update_scheduled({ date: stateDate })
				: m.admin_update_draft()
		];
		if (shownIn.length === 0) parts.push(m.admin_update_shown_none_later({ language }));
		else if (shownIn.length < data.locales.length) {
			parts.push(m.admin_update_shown_partly_later({ languages: languages(shownIn), language }));
		}
		if (data.mailOn) parts.push(m.admin_update_mail({ kind }));
		return parts.join(' ');
	});

	// The date and texts typed but not yet saved, so the save button names what
	// saving does: a date that has come, on a post some language lists, puts it
	// out. Forgotten whenever the form is clean again, after a save or a discard.
	let typedDate = $state<string | null>(null);
	let typedLocales = $state<Record<string, boolean>>({});
	$effect(() => {
		if (!dirty) {
			typedDate = null;
			typedLocales = {};
		}
	});
	const liveAfterSave = $derived.by(() => {
		const raw = typedDate ?? utcInputValue(data.post.publishedAt);
		const iso = fromUtcInput(raw);
		const date = iso ? new Date(iso) : null;
		if (!date || Number.isNaN(date.getTime()) || date > data.now) return false;
		const locales = [
			...savedLocales,
			...Object.entries(typedLocales)
				.filter(([, filled]) => filled)
				.map(([locale]) => locale)
		];
		return updateShownIn(locales, data.locales, data.defaultLocale).length > 0;
	});
	const saveLabel = $derived(liveAfterSave ? m.admin_save_and_publish_live() : m.admin_save());

	// A locale counts as typed once both its fields hold text, as
	// `set_translations` stores only a locale whose required fields are filled.
	function typed(locale: string) {
		const field = (name: string) =>
			(document.querySelector(`[name="${name}.${locale}"]`) as HTMLInputElement | null)?.value;
		typedLocales[locale] = Boolean(field('title')?.trim() && field('body')?.trim());
	}

	// What the typed UTC date is where the person sits: the field cannot say,
	// and only the browser knows the zone. Empty until then, and on the server.
	let localTime = $state('');
	let zone = $state<string | null>(null);
	onMount(() => (zone = Intl.DateTimeFormat().resolvedOptions().timeZone));
	$effect(() => {
		const iso = fromUtcInput(typedDate ?? utcInputValue(data.post.publishedAt));
		const date = iso ? new Date(iso) : null;
		localTime =
			zone && zone !== 'UTC' && date && !Number.isNaN(date.getTime())
				? new Intl.DateTimeFormat(data.locale, {
						dateStyle: 'medium',
						timeStyle: 'short',
						timeZone: zone
					}).format(date)
				: '';
	});

	// The body as the portal's updates page prints it: plain text with its line
	// breaks, under the title, per language as typed.
	let preview = $state<Record<string, { title: string; body: string }>>({});
	const previewFor = (locale: string) =>
		preview[locale] ?? {
			title: translationFor(locale)?.title ?? '',
			body: translationFor(locale)?.body ?? ''
		};

	const announcedLabel = m.admin_announced_subprocessors();
	const fieldLabels = $derived({
		slug: m.admin_slug(),
		kind: m.admin_kind(),
		publishedAt: m.admin_update_published_at(),
		subprocessor: announcedLabel,
		subprocessor_noscript: announcedLabel,
		...Object.fromEntries(
			data.subprocessors.map((item) => [`direction.${item.id}`, announcedLabel])
		),
		...Object.fromEntries(
			data.locales.flatMap((locale) => [
				[`title.${locale}`, `${m.admin_title()} (${endonym(locale)})`],
				[`body.${locale}`, `${m.admin_body()} (${endonym(locale)})`]
			])
		)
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
		// Only a live post covers anything (`noticeCoverage` reads live posts, listed
		// in a language or not), so only deleting one can bring a warning back.
		const live = contentState === 'published' || contentState === 'hidden';
		if (live && data.post.subprocessors.length > 0) {
			parts.push(m.admin_update_delete_announces());
		}
		parts.push(m.admin_update_delete_final());
		return parts.join(' ');
	});

	const dateError = $derived(form?.field === 'publishedAt' ? m.admin_error_invalid() : null);
</script>

<!-- Any of the editor's forms refused because the update changed since this
     page loaded: a person's edit, or their agent's, landed first. -->
<StaleNotice {form} />

<EditorShell
	title={data.breadcrumb}
	state={contentState}
	{stateDate}
	meta={updateKindLabel(data.post.kind)}
	portalHref={data.portalHref}
	{formId}
	{fieldLabels}
	{saveLabel}
	bind:dirty
>
	{#snippet main()}
		<form id={formId} method="POST" action="?/save" use:enhance={guardSubmit} class="grid gap-6">
			<!-- The version this page loaded: saving over a newer one is refused
			     rather than silently overwriting it (operations spec §Operations). -->
			<input type="hidden" name="expectedUpdatedAt" value={data.post.updatedAt.toISOString()} />

			<LocaleTabs
				locales={data.locales}
				initial={data.locale}
				refused={form}
				completeness={completenessFor}
			>
				{#snippet children(locale)}
					{@const shown = previewFor(locale)}
					<div class="grid gap-3">
						<Field
							label={m.admin_title()}
							errorTestId="translation-error-title-{locale}"
							error={form?.locale === locale
								? textError(form, 'title', { max: TRANSLATION_MAX, required: true })
								: null}
						>
							<FieldControl>
								{#snippet children(describedBy)}
									<input
										data-testid="translation-title-{locale}"
										name="title.{locale}"
										value={translationFor(locale)?.title ?? ''}
										maxlength={TRANSLATION_MAX}
										aria-describedby={describedBy}
										placeholder={m.admin_placeholder_update_title()}
										oninput={(event) => {
											typed(locale);
											preview[locale] = {
												...previewFor(locale),
												title: (event.currentTarget as HTMLInputElement).value
											};
										}}
										class="w-full rounded-lg border border-transparent bg-transparent px-2 py-1 text-2xl text-ink placeholder:text-ink-faint hover:border-line focus:border-line-strong"
									/>
								{/snippet}
							</FieldControl>
						</Field>

						<Field
							label={m.admin_body()}
							hint={m.admin_update_body_hint()}
							errorTestId="translation-error-body-{locale}"
							error={form?.locale === locale
								? textError(form, 'body', { max: TRANSLATION_MAX, required: true })
								: null}
						>
							<Textarea
								data-testid="translation-body-{locale}"
								name="body.{locale}"
								rows={8}
								maxlength={TRANSLATION_MAX}
								value={translationFor(locale)?.body ?? ''}
								oninput={(event) => {
									typed(locale);
									preview[locale] = {
										...previewFor(locale),
										body: (event.currentTarget as HTMLTextAreaElement).value
									};
								}}
							/>
						</Field>

						<details class="rounded-lg border border-line" data-testid="update-preview-{locale}">
							<summary class="cursor-pointer px-3 py-2 text-sm text-ink-muted">
								{m.admin_update_preview()}
							</summary>
							<!-- The portal's article: date, kind, title, then the body as plain
							     text with its line breaks (`whitespace-pre-line`), nothing more. -->
							<article class="grid gap-1 border-t border-line px-4 py-3">
								<p class="text-sm text-ink-muted">
									{formatDay(data.post.publishedAt ?? data.now, locale)}
									<span class="ml-2">{updateKindLabel(data.post.kind)}</span>
								</p>
								<h2 class="text-lg font-semibold text-ink">{shown.title}</h2>
								<p class="max-w-[62ch] whitespace-pre-line text-ink">{shown.body}</p>
							</article>
						</details>
					</div>
				{/snippet}
			</LocaleTabs>

			<Panel title={m.admin_announced_subprocessors()}>
				<div class="grid gap-3">
					<p class="text-sm text-ink-muted">{m.admin_update_announces_hint()}</p>
					{#if form?.field === 'subprocessors'}
						<p class="text-sm text-danger" data-testid="announces-error">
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
		</form>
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
						oninput={(event) => (typedDate = (event.currentTarget as HTMLInputElement).value)}
					/>
				</Field>
				{#if localTime}
					<p class="-mt-2 text-sm text-ink-muted" data-testid="update-local-time">
						{m.admin_update_local_time({ time: localTime })}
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

		<HistoryPanel
			entries={data.history}
			allHref={data.staff.role === 'admin'
				? `${localizePath('/admin/audit', data.locale)}?subjectType=update_post&subjectId=${data.post.id}`
				: null}
			locale={data.locale}
		/>

		<DeletePanel label={m.admin_delete()} confirmText={deleteText} />
	{/snippet}
</EditorShell>
