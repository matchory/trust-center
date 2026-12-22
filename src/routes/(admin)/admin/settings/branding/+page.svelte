<script lang="ts">
	import { enhance } from '$app/forms';
	import { invalidate } from '$app/navigation';
	import { tick } from 'svelte';
	import { confirmed } from '#lib/admin/confirm.ts';
	import { changedNames, putBack, snapshotOf } from '#lib/admin/dirty.ts';
	import { guarded } from '#lib/admin/submit-guard.svelte.ts';
	import LocaleTabs from '#lib/components/admin/LocaleTabs.svelte';
	import LogoField from '#lib/components/admin/LogoField.svelte';
	import TypefaceField from '#lib/components/admin/TypefaceField.svelte';
	import StaleNotice from '#lib/components/admin/StaleNotice.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import ColorInput from '#lib/components/ui/ColorInput.svelte';
	import Textarea from '#lib/components/ui/Textarea.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import Notice from '#lib/components/ui/Notice.svelte';
	import Badge from '#lib/components/ui/Badge.svelte';
	import Check from '@lucide/svelte/icons/check';
	import Ban from '@lucide/svelte/icons/ban';
	import CircleAlert from '@lucide/svelte/icons/circle-alert';
	import { HOME_LEAD_MAX, HOME_TITLE_MAX } from '#lib/content-types.ts';
	import {
		contrastReadout,
		isHexColour,
		MIN_SURFACE_LUMINANCE,
		relativeLuminance,
		WCAG_AA_TEXT
	} from '#lib/contrast.ts';
	import { formatBytes, formatDateTime, formatDay } from '#lib/format.ts';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	/** Through one derived: a load replaces `data`, and a field fed from it would lose its edit. */
	let branding = $derived(data.branding);

	/** Kept apart from `data`, so a reload that is not a save keeps them. */
	let edits = $state<{
		primary?: string;
		surface?: string;
		ink?: string;
		action?: string;
		sameAsAccent?: boolean;
	}>({});
	let primary = $derived(edits.primary ?? branding.primaryColor);
	let surface = $derived(edits.surface ?? branding.surfaceColor);
	let ink = $derived(edits.ink ?? branding.inkColor);
	let sameAsAccent = $derived(edits.sameAsAccent ?? branding.actionColor === null);
	let action = $derived(edits.action ?? branding.actionColor ?? branding.primaryColor);

	let refusedIssues = $derived(
		(form as { issues?: { field: string; message: string }[] } | null)?.issues
	);
	let issues = $derived(refusedIssues ?? data.issues);

	let readout = $derived(contrastReadout(primary, surface));
	let surfaceTooDark = $derived(
		isHexColour(surface) && relativeLuminance(surface) < MIN_SURFACE_LUMINANCE
	);
	const ratioFormat = $derived(
		new Intl.NumberFormat(data.locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
	);

	// The default reset restores the values first rendered, not those just saved. File inputs are
	// cleared, or the next save uploads them again.
	const keepValues = guarded(({ formData, formElement }) => {
		const posted = snapshotOf(formData);
		const postedEdits = { ...edits };
		const postedFamily = googleFamily;
		// By `input`, which the reload does not fire. A `change` can follow it, with the old value.
		let typed = posted;
		const track = () => (typed = snapshotOf(new FormData(formElement)));
		formElement.addEventListener('input', track);
		const files = [...formElement.querySelectorAll<HTMLInputElement>('input[type="file"]')].map(
			(input) => ({ input, file: input.files?.[0] })
		);

		return async ({ result, update }) => {
			await update({ reset: false });
			await tick();
			formElement.removeEventListener('input', track);
			if (result.type !== 'success') return;
			for (const key of Object.keys(postedEdits) as (keyof typeof edits)[]) {
				if (edits[key] === postedEdits[key]) delete edits[key];
			}
			removedLogos = {};
			removedFaces = [];
			removedAt = undefined;
			if (googleFamily === postedFamily) googleFamily = null;
			for (const { input, file } of files) {
				if (input.files?.[0] !== file) continue;
				input.value = '';
				// Makes the logo's preview drop the file it was showing.
				input.dispatchEvent(new Event('change', { bubbles: true }));
			}
			await tick();
			for (const name of changedNames(posted, typed)) {
				// The colours are in `edits`, which kept them.
				if (typed.has(name) && !name.endsWith('Color'))
					putBack(formElement, name, typed.get(name)!);
			}
		};
	});

	const defaultHomeTitle = (locale: string) => {
		const options = { locale: locale as 'de' | 'en' };
		return data.hasOrganizationName
			? m.portal_home_title({ organisation: branding.organizationName }, options)
			: m.portal_home_title_we(undefined, options);
	};

	const REMOVE_LOGO_FORM = 'branding-remove-logo';
	const REMOVE_LOGO = '?/removeLogo';
	const REMOVE_FONT = '?/removeFont';
	const REMOVE_FONT_FORM = 'branding-remove-font';

	let googleFamily = $state<string | null>(null);

	/** A removal does not reload the page's data, which would drop unsaved edits: these stand in. */
	let removedLogos = $state<{ logo?: boolean; logoDark?: boolean }>({});
	let removedAt = $state<Date | undefined>(undefined);
	let removedFaces = $state<string[]>([]);
	let fontFaces = $derived(
		removedFaces.includes('all')
			? []
			: branding.fontFaces.filter((face) => !removedFaces.includes(face.key))
	);
	let googleFont = $derived(fontFaces.length > 0 ? branding.googleFont : null);
	let logoUrl = $derived(removedLogos.logo ? null : branding.logoUrl);
	let darkLogoUrl = $derived(removedLogos.logoDark ? null : branding.darkLogoUrl);
	let updatedAt = $derived(removedAt ?? data.updatedAt);
	let version = $derived(updatedAt?.toISOString() ?? '');

	const removeLogo = confirmed(async ({ result, update }) => {
		if (result.type !== 'success' || !result.data) return update({ refreshAll: false });
		const answer = result.data as { removed: 'logo' | 'logoDark'; updatedAt?: Date };
		removedLogos[answer.removed] = true;
		if (answer.updatedAt) removedAt = answer.updatedAt;
		await update({ refreshAll: false });
		// Reloads the root layout, whose data has the sidebar's logo, but not this page's own.
		await invalidate('app:branding');
	});
	const removeFont = confirmed(async ({ result, update }) => {
		if (result.type === 'success' && result.data) {
			const answer = result.data as { removedFace: string; updatedAt?: Date };
			removedFaces = [...removedFaces, answer.removedFace];
			if (answer.updatedAt) removedAt = answer.updatedAt;
		}
		await update({ refreshAll: false });
	});

	let fontRefusal = $derived(
		form?.message?.startsWith('font-')
			? (form as { field: string; message: string; file?: string; other?: string })
			: null
	);
	let uploadLimit = $derived(formatBytes(data.maxUploadBytes, data.locale));
	let logoHint = $derived(m.admin_branding_logo_hint({ limit: uploadLimit }));

	const hexError = (value: string, disabled = false) =>
		disabled || isHexColour(value) ? null : m.admin_branding_hex_invalid();

	const homeCompleteness = (locale: string) => ({
		missing: [branding.homeTitle[locale], branding.homeLead[locale]].filter((v) => !v).length,
		total: 2
	});
</script>

{#snippet corner(value: string)}
	<span
		aria-hidden="true"
		class="size-4 border-t-2 border-l-2 border-current {value === 'soft'
			? 'rounded-tl-[8px]'
			: 'rounded-tl-[4px]'}"
	></span>
{/snippet}

{#snippet weight(value: string)}
	<span
		aria-hidden="true"
		class="text-lg leading-none {value === 'light' ? 'font-light' : 'font-normal'}"
	>
		Aa
	</span>
{/snippet}

{#snippet choices(group: {
	name: string;
	legend: string;
	hint: string;
	current: string;
	options: { value: string; label: string }[];
	sample: import('svelte').Snippet<[string]>;
})}
	<fieldset class="grid gap-1.5">
		<legend class="mb-1.5 text-sm font-medium text-ink">{group.legend}</legend>
		<div class="flex h-9 w-fit gap-1 rounded-lg border border-line-strong p-1">
			{#each group.options as option (option.value)}
				<label
					data-testid="branding-{group.name}-{option.value}"
					class="flex cursor-pointer items-center gap-2 rounded-md px-2.5 text-sm text-ink-muted hover:bg-panel-muted has-checked:bg-accent has-checked:text-accent-ink has-focus-visible:ring-2 has-focus-visible:ring-accent"
				>
					<input
						type="radio"
						name={group.name}
						value={option.value}
						checked={option.value === group.current}
						class="sr-only"
					/>
					{@render group.sample(option.value)}
					{option.label}
				</label>
			{/each}
		</div>
		<span class="text-sm text-ink-muted">{group.hint}</span>
	</fieldset>
{/snippet}

<PageHeader title={m.admin_branding()} />

<div class="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
	{#if issues.length > 0}
		<Notice
			class="lg:col-span-2"
			tone="warn"
			title={m.admin_branding_issues_title()}
			data-testid="branding-issues"
		>
			<ul class="grid gap-1">
				{#each issues as issue (issue.field)}
					<li data-testid="branding-issue-{issue.field}">{issue.message}</li>
				{/each}
			</ul>
		</Notice>
	{/if}

	<form
		method="POST"
		action="?/save"
		enctype="multipart/form-data"
		use:enhance={keepValues}
		class="grid gap-4"
	>
		<input type="hidden" name="version" value={version} />
		<StaleNotice {form} />
		<Panel title={m.admin_branding_identity()}>
			<div class="grid gap-4">
				<Field label={m.admin_organization_name()}>
					<Input
						data-testid="branding-organization-name"
						name="organizationName"
						value={branding.organizationName}
						required
					/>
				</Field>

				<Field label={m.portal_imprint()}>
					<Input
						type="url"
						name="imprintUrl"
						value={branding.imprintUrl ?? ''}
						placeholder={m.admin_placeholder_imprint_url()}
					/>
				</Field>

				<Field label={m.portal_privacy()}>
					<Input
						type="url"
						name="privacyUrl"
						value={branding.privacyUrl ?? ''}
						placeholder={m.admin_placeholder_privacy_url()}
					/>
				</Field>

				<Field label={m.admin_contact_email()}>
					<Input
						type="email"
						name="contactEmail"
						value={branding.contactEmail ?? ''}
						placeholder={m.admin_placeholder_contact_email()}
					/>
				</Field>
			</div>
		</Panel>

		<Panel title={m.admin_branding_home()}>
			<LocaleTabs locales={data.locales} initial={data.locale} completeness={homeCompleteness}>
				{#snippet children(locale)}
					<div class="grid gap-4">
						<Field
							label={m.admin_branding_home_title()}
							hint={m.admin_branding_home_title_hint({ title: defaultHomeTitle(locale) })}
						>
							<Input
								data-testid="branding-home-title-{locale}"
								name="homeTitle.{locale}"
								maxlength={HOME_TITLE_MAX}
								value={branding.homeTitle[locale] ?? ''}
							/>
						</Field>
						<Field label={m.admin_branding_home_lead()} hint={m.admin_branding_home_lead_hint()}>
							<Textarea
								data-testid="branding-home-lead-{locale}"
								name="homeLead.{locale}"
								rows={3}
								maxlength={HOME_LEAD_MAX}
								value={branding.homeLead[locale] ?? ''}
							/>
						</Field>
					</div>
				{/snippet}
			</LocaleTabs>
		</Panel>

		<Panel title={m.admin_branding_colours()}>
			<div class="grid gap-4">
				<Field label={m.admin_color_primary()} for="branding-primary" error={hexError(primary)}>
					<ColorInput
						id="branding-primary"
						name="primaryColor"
						bind:value={() => primary, (value) => (edits.primary = value)}
						saved={branding.primaryColor}
						pickLabel={m.admin_branding_pick_colour({ colour: m.admin_color_primary() })}
						testId="branding-primary-color"
					/>
				</Field>

				<Field label={m.admin_color_surface()} for="branding-surface" error={hexError(surface)}>
					<ColorInput
						id="branding-surface"
						name="surfaceColor"
						bind:value={() => surface, (value) => (edits.surface = value)}
						saved={branding.surfaceColor}
						pickLabel={m.admin_branding_pick_colour({ colour: m.admin_color_surface() })}
						testId="branding-surface-color"
					/>
				</Field>

				<!-- Visitors read the darker accent derived from it, so a low ratio is no warning. -->
				<p
					data-testid="branding-contrast"
					data-passes={readout ? readout.passes : undefined}
					class="flex flex-wrap items-center gap-2"
				>
					<Badge
						tone={!readout ? 'neutral' : readout.passes ? 'ok' : 'warn'}
						icon={!readout ? undefined : readout.passes ? Check : CircleAlert}
					>
						{m.admin_branding_contrast({
							ratio: readout ? ratioFormat.format(readout.ratio) : '–'
						})}
					</Badge>
					{#if surfaceTooDark}
						<span class="text-sm text-ink-muted" data-testid="branding-contrast-surface">
							{m.admin_branding_issue_surface_too_dark()}
						</span>
					{:else if readout && !readout.passes}
						<span class="text-sm text-ink-muted">
							{m.admin_branding_contrast_fails({
								target: WCAG_AA_TEXT.toLocaleString(data.locale)
							})}
						</span>
					{/if}
				</p>

				<Field label={m.admin_color_ink()} for="branding-ink" error={hexError(ink)}>
					<ColorInput
						id="branding-ink"
						name="inkColor"
						bind:value={() => ink, (value) => (edits.ink = value)}
						saved={branding.inkColor}
						pickLabel={m.admin_branding_pick_colour({ colour: m.admin_color_ink() })}
						testId="branding-ink-color"
					/>
				</Field>

				<Field
					label={m.admin_branding_action_color()}
					for="branding-action"
					hint={m.admin_branding_action_color_hint()}
					error={hexError(action, sameAsAccent)}
				>
					<ColorInput
						id="branding-action"
						name="actionColor"
						bind:value={() => action, (value) => (edits.action = value)}
						saved={branding.actionColor ?? branding.primaryColor}
						disabled={sameAsAccent}
						pickLabel={m.admin_branding_pick_colour({ colour: m.admin_branding_action_color() })}
						testId="branding-action-color"
					/>
				</Field>
				<label class="flex items-center gap-2 text-sm">
					<input
						type="checkbox"
						data-testid="branding-action-same"
						name="actionSameAsAccent"
						bind:checked={
							() => sameAsAccent,
							(checked) => {
								edits.sameAsAccent = checked;
								// What the field shows now, not what a reload may bring.
								if (!checked) edits.action ??= action;
							}
						}
					/>
					{m.admin_branding_action_same()}
				</label>
			</div>
		</Panel>

		<Panel title={m.admin_branding_shape()}>
			<div class="grid gap-4">
				{@render choices({
					name: 'cornerStyle',
					legend: m.admin_branding_corner_style(),
					hint: m.admin_branding_corner_style_hint(),
					current: branding.cornerStyle,
					options: [
						{ value: 'soft', label: m.admin_branding_corner_soft() },
						{ value: 'crisp', label: m.admin_branding_corner_crisp() }
					],
					sample: corner
				})}

				{@render choices({
					name: 'bodyWeight',
					legend: m.admin_branding_body_weight(),
					hint: m.admin_branding_body_weight_hint(),
					current: branding.bodyWeight,
					options: [
						{ value: 'regular', label: m.admin_branding_body_weight_regular() },
						{ value: 'light', label: m.admin_branding_body_weight_light() }
					],
					sample: weight
				})}
			</div>
		</Panel>

		<Panel
			title={m.admin_branding_typeface()}
			description={data.googleFontsEnabled
				? m.admin_branding_typeface_hint()
				: m.admin_branding_typeface_hint_upload()}
		>
			<TypefaceField
				faces={fontFaces}
				{googleFont}
				googleFontsEnabled={data.googleFontsEnabled}
				googleFonts={data.googleFonts}
				locale={data.locale}
				refusal={fontRefusal}
				removeForm={REMOVE_FONT_FORM}
				removeAction={REMOVE_FONT}
				bind:chosen={googleFamily}
			/>
		</Panel>

		<Panel title={m.admin_branding_logos()}>
			<div class="grid gap-6">
				<LogoField
					label={m.admin_logo()}
					hint={logoHint}
					name="logo"
					testId="branding-logo"
					storedUrl={logoUrl}
					alt={branding.organizationName}
					maxBytes={data.maxUploadBytes}
					locale={data.locale}
					remove={{
						form: REMOVE_LOGO_FORM,
						action: REMOVE_LOGO,
						label: m.admin_branding_logo_remove(),
						confirm: m.admin_branding_logo_remove_confirm({ name: branding.organizationName })
					}}
				/>

				<LogoField
					label={m.admin_branding_logo_dark()}
					hint={`${m.admin_branding_logo_dark_hint()} ${logoHint}`}
					name="logoDark"
					testId="branding-logo-dark"
					storedUrl={darkLogoUrl}
					alt={branding.organizationName}
					dark
					maxBytes={data.maxUploadBytes}
					locale={data.locale}
					remove={{
						form: REMOVE_LOGO_FORM,
						action: REMOVE_LOGO,
						label: m.admin_branding_logo_dark_remove(),
						confirm: logoUrl
							? m.admin_branding_logo_dark_remove_confirm()
							: m.admin_branding_logo_dark_remove_confirm_name({ name: branding.organizationName })
					}}
				/>
			</div>
		</Panel>

		<Panel title={m.admin_branding_security()}>
			<div class="grid gap-4">
				<Field
					label={m.admin_branding_security_contact()}
					hint={m.admin_branding_security_contact_hint()}
				>
					<Input
						type="email"
						data-testid="branding-security-contact"
						name="securityContactEmail"
						value={branding.securityContactEmail ?? ''}
						placeholder={m.admin_placeholder_security_email()}
					/>
				</Field>

				<Field
					label={m.admin_branding_vulnerability_policy()}
					hint={m.admin_branding_vulnerability_policy_hint()}
				>
					<Input
						type="url"
						data-testid="branding-vulnerability-policy"
						name="vulnerabilityPolicyUrl"
						value={branding.vulnerabilityPolicyUrl ?? ''}
						placeholder={m.admin_placeholder_vulnerability_policy_url()}
					/>
				</Field>

				<Field label={m.admin_branding_status_page()} hint={m.admin_branding_status_page_hint()}>
					<Input
						type="url"
						data-testid="branding-status-page"
						name="statusPageUrl"
						value={branding.statusPageUrl ?? ''}
						placeholder={m.admin_placeholder_status_page_url()}
					/>
				</Field>

				<p class="text-sm text-ink-muted" data-testid="branding-security-expires">
					{#if !branding.securityContactEmail}
						{m.admin_branding_security_unpublished()}
					{:else if !data.securityExpires}
						{m.admin_branding_security_expires_never()}
					{:else if data.securityExpires.getTime() <= Date.now()}
						{m.admin_branding_security_expired({
							date: formatDay(data.securityExpires, data.locale)
						})}
					{:else}
						{m.admin_branding_security_expires({
							date: formatDay(data.securityExpires, data.locale)
						})}
					{/if}
				</p>
			</div>
		</Panel>

		{#if form?.field && !refusedIssues && form.message !== 'stale' && !fontRefusal}
			<p data-testid="branding-error" class="text-sm text-danger">
				{form.message === 'type'
					? m.admin_branding_logo_type_refused()
					: form.message === 'too-large'
						? m.admin_branding_logo_size_refused({ limit: uploadLimit })
						: m.admin_branding_error_invalid()}
			</p>
		{/if}

		{#if form?.saved}
			<p data-testid="branding-saved" class="text-sm text-ok">{m.admin_saved()}</p>
		{/if}

		<div class="flex flex-wrap items-center gap-3">
			<Button variant="primary" data-testid="branding-save">
				{m.admin_save()}
			</Button>

			<!-- `data-sveltekit-reload`: the client router never re-runs the load for a link to the current page. -->
			<a
				href={localizePath('/admin/settings/branding', data.locale)}
				data-sveltekit-reload
				data-testid="branding-discard"
				class="text-sm underline underline-offset-4"
			>
				{m.admin_discard()}
			</a>

			<a
				href={localizePath('/', data.locale)}
				target="_blank"
				rel="noopener"
				data-testid="branding-preview"
				class="text-sm underline underline-offset-4"
			>
				{m.admin_branding_preview()}
			</a>

			<span class="text-sm text-ink-muted" data-testid="branding-saved-at">
				{updatedAt
					? m.admin_last_saved({ at: formatDateTime(updatedAt, data.locale) })
					: m.admin_never_saved()}
			</span>
		</div>
	</form>

	<!-- Forms cannot nest: the removal buttons inside the page form submit these by `form=`. -->
	<form id={REMOVE_LOGO_FORM} method="POST" action={REMOVE_LOGO} use:enhance={removeLogo} hidden>
		<input type="hidden" name="version" value={version} />
	</form>
	<form id={REMOVE_FONT_FORM} method="POST" action={REMOVE_FONT} use:enhance={removeFont} hidden>
		<input type="hidden" name="version" value={version} />
	</form>

	<Notice tone="info" title={m.admin_branding_affects_title()} data-testid="branding-affects">
		<ul class="grid gap-1.5">
			{#each [m.admin_branding_affects_portal(), m.admin_branding_affects_mail(), m.admin_branding_affects_pdf()] as item (item)}
				<li class="flex items-start gap-2">
					<Check size={16} class="mt-0.5 shrink-0 text-ok" aria-hidden="true" />
					<span>{item}</span>
				</li>
			{/each}
			<li class="flex items-start gap-2" data-testid="branding-affects-not">
				<Ban size={16} class="mt-0.5 shrink-0 text-ink-muted" aria-hidden="true" />
				<span>{m.admin_branding_affects_not_console()}</span>
			</li>
		</ul>
	</Notice>
</div>
