<script lang="ts">
	import { enhance } from '$app/forms';
	import { invalidate } from '$app/navigation';
	import { confirmed } from '#lib/admin/confirm.ts';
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

	/**
	 * The page's own saved branding, read through one derived rather than as
	 * `data.branding.x` at each field: `data` is a new object whenever any load
	 * reruns (the root layout's, after a logo's removal), and a field fed
	 * straight from it is re-rendered from what is saved, dropping the
	 * operator's unsaved edit. This load did not rerun, so the object is the
	 * same one and nothing downstream of it moves.
	 */
	let branding = $derived(data.branding);

	/**
	 * The colour fields' unsaved edits, over the saved values. Live state,
	 * because the readout follows the operator's typing and picking before
	 * anything is saved. Kept apart from `data` rather than seeded from it once
	 * (which followed the form's reset after a save to an empty hex: the
	 * "NaN:1" and the black pickers) or derived from it (which a reload of the
	 * page's data replaces): a reload that is not a save, such as removing a
	 * logo, keeps what the operator was changing, and a successful save clears
	 * the edits because they are then what `data` holds.
	 */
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
	// While "same as accent" is on, the field shows the accent it stands for.
	let action = $derived(edits.action ?? branding.actionColor ?? branding.primaryColor);

	// What the page warns about: a refused save names every fault in what was
	// submitted; otherwise it is whatever the stored theme still gets wrong (a
	// value saved before these rules existed keeps rendering, and keeps warning).
	let refusedIssues = $derived(
		(form as { issues?: { field: string; message: string }[] } | null)?.issues
	);
	let issues = $derived(refusedIssues ?? data.issues);

	// The operator's brand colour as given, on their own portal's surface. Null
	// while either hex is incomplete, which shows a dash rather than a number.
	let readout = $derived(contrastReadout(primary, surface));
	// Below the floor the save is refused for the surface itself, and the
	// sentence about the accent being readable on it would not be true; the
	// surface's own reason shows instead.
	let surfaceTooDark = $derived(
		isHexColour(surface) && relativeLuminance(surface) < MIN_SURFACE_LUMINANCE
	);
	const ratioFormat = $derived(
		new Intl.NumberFormat(data.locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
	);

	// Kept across a save rather than reset: what was submitted is what was saved,
	// and the default reset puts every field back to what the page was first
	// rendered with until the data reloads (the radios lost their selection, the
	// colours went blank). Only the file inputs are cleared, so a chosen logo or
	// font is not uploaded again by the next save.
	const keepValues = guarded(() => async ({ formElement, result, update }) => {
		await update({ reset: false });
		if (result.type !== 'success') return;
		edits = {};
		removedLogos = {};
		removedFaces = [];
		removedAt = undefined;
		googleFamily = null;
		for (const input of formElement.querySelectorAll<HTMLInputElement>('input[type="file"]')) {
			input.value = '';
			// So a logo's preview of the file it was holding gives way to the
			// stored logo it has become.
			input.dispatchEvent(new Event('change', { bubbles: true }));
		}
	});

	/**
	 * The heading the portal shows in a locale while the field is empty, as the
	 * portal home words it: the saved organisation name (a name typed and not
	 * saved yet is not what a visitor reads), or the product's own title while
	 * the name is still the default, where "Trust Center Trust Center" would be
	 * the result of a placeholder.
	 */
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

	/** The Google family chosen in the picker and not saved yet. */
	let googleFamily = $state<string | null>(null);

	/**
	 * A logo's removal answers with what it changed rather than reloading the
	 * page's own data: a reload re-renders every field from what is saved, and
	 * would drop the edits the operator has not saved yet in the rest of the
	 * form. Both give way to the reloaded data after the next successful save.
	 * The removal does not renew security.txt, so its expiry stays as loaded.
	 */
	let removedLogos = $state<{ logo?: boolean; logoDark?: boolean }>({});
	let removedAt = $state<Date | undefined>(undefined);
	/** Faces removed since the page's data was loaded, by key; `all` for every one. */
	let removedFaces = $state<string[]>([]);
	let fontFaces = $derived(
		removedFaces.includes('all')
			? []
			: branding.fontFaces.filter((face) => !removedFaces.includes(face.key))
	);
	let googleFont = $derived(fontFaces.length > 0 ? branding.googleFont : null);
	let logoUrl = $derived(removedLogos.logo ? null : branding.logoUrl);
	let darkLogoUrl = $derived(removedLogos.logoDark ? null : branding.darkLogoUrl);
	// The last-saved line, and the version both forms send back: a write this
	// page did not see makes the other form's next submission stale.
	let updatedAt = $derived(removedAt ?? data.updatedAt);
	let version = $derived(updatedAt?.toISOString() ?? '');

	const removeLogo = confirmed(async ({ result, update }) => {
		if (result.type !== 'success' || !result.data) return update({ invalidateAll: false });
		const answer = result.data as { removed: 'logo' | 'logoDark'; updatedAt?: Date };
		removedLogos[answer.removed] = true;
		if (answer.updatedAt) removedAt = answer.updatedAt;
		await update({ invalidateAll: false });
		// The console's sidebar draws the logo from the root layout's data, which
		// this reloads without the page's own (that load does not depend on it).
		await invalidate('app:branding');
	});
	const removeFont = confirmed(async ({ result, update }) => {
		if (result.type === 'success' && result.data) {
			const answer = result.data as { removedFace: string; updatedAt?: Date };
			removedFaces = [...removedFaces, answer.removedFace];
			if (answer.updatedAt) removedAt = answer.updatedAt;
		}
		await update({ invalidateAll: false });
	});

	/** A refusal about the typeface, from the save or from a face's removal. */
	let fontRefusal = $derived(
		form?.message?.startsWith('font-')
			? (form as { field: string; message: string; file?: string; other?: string })
			: null
	);
	let uploadLimit = $derived(formatBytes(data.maxUploadBytes, data.locale));
	let logoHint = $derived(m.admin_branding_logo_hint({ limit: uploadLimit }));
	let logoLabels = $derived({
		none: m.admin_branding_logo_none(),
		replace: m.admin_branding_logo_replace(),
		unsaved: m.admin_branding_logo_unsaved(),
		typeRefused: m.admin_branding_logo_type_refused(),
		sizeRefused: m.admin_branding_logo_size_refused({ limit: uploadLimit })
	});

	const hexError = (value: string, disabled = false) =>
		disabled || isHexColour(value) ? null : m.admin_branding_hex_invalid();

	// Both fields are optional, so "missing" here means "shows the product's
	// own text", which is what the chip's count tells the operator.
	const homeCompleteness = (locale: string) => ({
		missing: [branding.homeTitle[locale], branding.homeLead[locale]].filter((v) => !v).length,
		total: 2
	});
</script>

{#snippet corner(value: string)}
	<!-- The corner of a card at the radius it gets: 8px soft, 4px crisp, as
	     `brandingCss()` writes `--ui-radius`. -->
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
		<!-- `h-9`: the console's one control height, which the padded labels
		     overshot by a pixel and a half. -->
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

<!-- A7 lays this screen out in two columns, with "What this affects" as a right
     rail rather than a panel below the fold. It is what an operator checks
     *while* changing a colour — the boundary between the portal and this
     console — so it belongs beside the fields, not under them. -->
<div class="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
	<!-- Inside the page's grid, across both columns, so the grid's gap keeps
	     it off the form rather than a margin of its own. -->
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

	<!-- No `max-w-lg`: the grid column is the measure now, and A7 draws these
	     fields spanning their panel. -->
	<form
		method="POST"
		action="?/save"
		enctype="multipart/form-data"
		use:enhance={keepValues}
		class="grid gap-4"
	>
		<input type="hidden" name="version" value={version} />
		<StaleNotice {form} />
		<!-- Two named panels, as A7 groups them. One unnamed panel made
		     "organisation name" and "imprint URL" read as the same kind of
		     setting; they are not, and only one of the two is a colour decision. -->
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

				<!-- §9.6's readout. `data-passes` carries the verdict for the suite,
				     because the number moves with the picker and the verdict is what
				     the operator is being told; it is absent while a hex is
				     incomplete, when there is no verdict to give. With no
				     JavaScript this renders the saved pair's ratio.
				     The raw colour is measured because it is what the operator
				     chose, but it is not what visitors read: text and links on the
				     portal use the accent `brandingCss()` derives from it, darkened
				     until it reads on any surface this page lets them save. So a
				     low ratio is a note about the derivation, not a warning that
				     visitors cannot read the portal, which was never true.
				     A badge as A7 draws it, and with a glyph in every tone but
				     neutral, by A10's rule. -->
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
					<!-- Disabled while "same as accent" is on, so nothing is posted
					     for it: the checkbox is what says "none", and a stored null
					     survives a save. -->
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
						bind:checked={() => sameAsAccent, (checked) => (edits.sameAsAccent = checked)}
					/>
					{m.admin_branding_action_same()}
				</label>
			</div>
		</Panel>

		<Panel title={m.admin_branding_shape()}>
			<div class="grid gap-4">
				<!-- Radios drawn as what they choose, rather than a select of two
				     words: the corner as a box with that radius, the weight as
				     "Aa" set in it. Real radios under the labels, so the group has
				     a name, arrow keys move within it and it posts without
				     JavaScript; `w-fit` keeps the group as wide as its options,
				     as `StatusSegmented` does. -->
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

		<!-- Google is named only where the picker is offered. -->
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
				maxFontBytes={data.maxFontBytes}
				maxFontSourceBytes={data.maxFontSourceBytes}
				locale={data.locale}
				refusal={fontRefusal}
				removeForm={REMOVE_FONT_FORM}
				removeAction={REMOVE_FONT}
				bind:chosen={googleFamily}
			/>
		</Panel>

		<Panel title={m.admin_branding_logos()}>
			<!-- A7 draws the current logo as a preview tile beside a dashed
			     replacement target. The tile shows a chosen file at once, before
			     it is saved, and says so. -->
			<div class="grid gap-6">
				<LogoField
					label={m.admin_logo()}
					hint={logoHint}
					name="logo"
					testId="branding-logo"
					storedUrl={logoUrl}
					alt={branding.organizationName}
					maxBytes={data.maxUploadBytes}
					labels={logoLabels}
					remove={{
						form: REMOVE_LOGO_FORM,
						action: REMOVE_LOGO,
						label: m.admin_branding_logo_remove(),
						confirm: m.admin_branding_logo_remove_confirm({ name: branding.organizationName })
					}}
				/>

				<!-- The dark ramp's canvas whatever the console's own mode: this logo
				     is only ever shown on a dark ground, so that is the ground to
				     judge it on. -->
				<LogoField
					label={m.admin_branding_logo_dark()}
					hint={`${m.admin_branding_logo_dark_hint()} ${logoHint}`}
					name="logoDark"
					testId="branding-logo-dark"
					storedUrl={darkLogoUrl}
					alt={branding.organizationName}
					dark
					maxBytes={data.maxUploadBytes}
					labels={logoLabels}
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
					<!-- The three states `securityTxt()` publishes in: nothing without a
					     contact, nothing once the expiry has passed. -->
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
			<!-- A logo's refusal arrives as a reason; anything else is a
			     value the stored shape would not take. The typeface's refusals are
			     said beside it, not here. -->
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

		<!-- Outside both panels, as A7 draws them: they act on the form, not on
		     either group of fields. -->
		<div class="flex flex-wrap items-center gap-3">
			<Button variant="primary" data-testid="branding-save">
				{m.admin_save()}
			</Button>

			<!-- A link, not a `type="reset"`: there is no client state to roll
			     back, so discarding *is* re-reading the server — and after a
			     failed submit a reset would restore the rejected values, which is
			     the opposite of what the word means. `data-sveltekit-reload`
			     forces a real navigation rather than SvelteKit's client router,
			     which treats a link to the page it is already on as a no-op and
			     never re-runs the load — leaving every field exactly as the
			     operator left it instead of what is saved. -->
			<a
				href={localizePath('/admin/settings/branding', data.locale)}
				data-sveltekit-reload
				data-testid="branding-discard"
				class="text-sm underline underline-offset-4"
			>
				{m.admin_discard()}
			</a>

			<!-- Opens the portal as visitors see it; a new tab so unsaved edits here
			     are not lost. -->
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

	<!-- The logos' removal buttons submit this, by `form`, from inside the page
	     form: forms cannot nest, and a removal must not save the rest. -->
	<form id={REMOVE_LOGO_FORM} method="POST" action={REMOVE_LOGO} use:enhance={removeLogo} hidden>
		<input type="hidden" name="version" value={version} />
	</form>
	<!-- The same for the typeface's faces: each button names its face. -->
	<form id={REMOVE_FONT_FORM} method="POST" action={REMOVE_FONT} use:enhance={removeFont} hidden>
		<input type="hidden" name="version" value={version} />
	</form>

	<Notice tone="info" title={m.admin_branding_affects_title()} data-testid="branding-affects">
		<!-- Static copy, and the last item is the load-bearing one: it is true
		     because the console's accent is a `--ui-` token and the operator's is
		     `--tc-`, and `tests/unit/theme-tokens.test.ts` (which forbids `--tc-`
		     in app.css) is what keeps it true. If that boundary ever moves, this
		     line becomes a lie on a compliance product's settings screen.
		     A list rather than a paragraph, as A7 draws it, and the last item
		     carries a *negative* glyph rather than a tick. What an operator is
		     checking here is the boundary — one prose sentence ending "they do
		     not affect this console" puts the only thing they came to confirm at
		     the end of a paragraph, in the same voice as the three things that
		     are affected. -->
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
