<script lang="ts">
	import { enhance } from '$app/forms';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import LocaleTabs from '#lib/components/admin/LocaleTabs.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import FileDropzone from '#lib/components/ui/FileDropzone.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Select from '#lib/components/ui/Select.svelte';
	import Textarea from '#lib/components/ui/Textarea.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import Notice from '#lib/components/ui/Notice.svelte';
	import Badge from '#lib/components/ui/Badge.svelte';
	import Check from '@lucide/svelte/icons/check';
	import Ban from '@lucide/svelte/icons/ban';
	import OctagonAlert from '@lucide/svelte/icons/octagon-alert';
	import { FONT_WEIGHTS, HOME_LEAD_MAX, HOME_TITLE_MAX } from '#lib/content-types.ts';
	import { contrastRatio, WCAG_AA_TEXT } from '#lib/contrast.ts';
	import { formatDateTime, formatDay } from '#lib/format.ts';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	/**
	 * The two colours the readout is about, held as local state because it
	 * updates as the operator drags the picker — before anything is saved and
	 * without a round trip. Seeded from the saved values; `data` is the fallback
	 * on a fresh load, not a source these track.
	 */
	// svelte-ignore state_referenced_locally
	let primary = $state(data.branding.primaryColor);
	// svelte-ignore state_referenced_locally
	let surface = $state(data.branding.surfaceColor);
	// svelte-ignore state_referenced_locally
	let sameAsAccent = $state(data.branding.actionColor === null);
	// A native colour input has no empty state, so while "same as accent" is on
	// it shows the accent it stands for rather than black.
	// svelte-ignore state_referenced_locally
	let action = $state(data.branding.actionColor ?? data.branding.primaryColor);

	// What the page warns about: a refused save names every fault in what was
	// submitted; otherwise it is whatever the stored theme still gets wrong (a
	// value saved before these rules existed keeps rendering, and keeps warning).
	let refusedIssues = $derived(
		(form as { issues?: { field: string; message: string }[] } | null)?.issues
	);
	let issues = $derived(refusedIssues ?? data.issues);

	// The operator's brand colour as *text on their own portal's surface*, which
	// is the pair §2.4 measures and the pair a reader actually has to resolve.
	// Not against the console: this page changes nothing here (see the copy
	// below).
	let ratio = $derived(contrastRatio(primary, surface));
	let passes = $derived(ratio >= WCAG_AA_TEXT);

	// Both fields are optional, so "missing" here means "shows the product's
	// own text", which is what the chip's count tells the operator.
	const homeCompleteness = (locale: string) => ({
		missing: [data.branding.homeTitle[locale], data.branding.homeLead[locale]].filter((v) => !v)
			.length,
		total: 2
	});
</script>

<PageHeader title={m.admin_branding()} />

{#if issues.length > 0}
	<Notice tone="warn" title={m.admin_branding_issues_title()} data-testid="branding-issues">
		<ul class="grid gap-1">
			{#each issues as issue (issue.field)}
				<li data-testid="branding-issue-{issue.field}">{issue.message}</li>
			{/each}
		</ul>
	</Notice>
{/if}

<!-- A7 lays this screen out in two columns, with "What this affects" as a right
     rail rather than a panel below the fold. It is what an operator checks
     *while* changing a colour — the boundary between the portal and this
     console — so it belongs beside the fields, not under them. -->
<div class="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
	<!-- No `max-w-lg`: the grid column is the measure now, and A7 draws these
	     fields spanning their panel. -->
	<form method="POST" enctype="multipart/form-data" use:enhance={guardSubmit} class="grid gap-4">
		<!-- Two named panels, as A7 groups them. One unnamed panel made
		     "organisation name" and "imprint URL" read as the same kind of
		     setting; they are not, and only one of the two is a colour decision. -->
		<Panel title={m.admin_branding_identity()}>
			<div class="grid gap-4">
				<Field label={m.admin_organization_name()}>
					<Input
						data-testid="branding-organization-name"
						name="organizationName"
						value={data.branding.organizationName}
						required
					/>
				</Field>

				<Field label={m.portal_imprint()}>
					<Input
						type="url"
						name="imprintUrl"
						value={data.branding.imprintUrl ?? ''}
						placeholder={m.admin_placeholder_imprint_url()}
					/>
				</Field>

				<Field label={m.portal_privacy()}>
					<Input
						type="url"
						name="privacyUrl"
						value={data.branding.privacyUrl ?? ''}
						placeholder={m.admin_placeholder_privacy_url()}
					/>
				</Field>

				<Field label={m.admin_contact_email()}>
					<Input
						type="email"
						name="contactEmail"
						value={data.branding.contactEmail ?? ''}
						placeholder={m.admin_placeholder_contact_email()}
					/>
				</Field>
			</div>
		</Panel>

		<Panel title={m.admin_branding_home()}>
			<LocaleTabs locales={data.locales} initial={data.locale} completeness={homeCompleteness}>
				{#snippet children(locale)}
					<div class="grid gap-4">
						<Field label={m.admin_branding_home_title()} hint={m.admin_branding_home_title_hint()}>
							<Input
								data-testid="branding-home-title-{locale}"
								name="homeTitle.{locale}"
								maxlength={HOME_TITLE_MAX}
								value={data.branding.homeTitle[locale] ?? ''}
							/>
						</Field>
						<Field label={m.admin_branding_home_lead()} hint={m.admin_branding_home_lead_hint()}>
							<Textarea
								data-testid="branding-home-lead-{locale}"
								name="homeLead.{locale}"
								rows={3}
								maxlength={HOME_LEAD_MAX}
								value={data.branding.homeLead[locale] ?? ''}
							/>
						</Field>
					</div>
				{/snippet}
			</LocaleTabs>
		</Panel>

		<Panel title={m.admin_branding_colours()}>
			<div class="grid gap-4">
				<Field label={m.admin_color_primary()}>
					<div class="flex items-center gap-2">
						<input
							type="color"
							data-testid="branding-primary-color"
							name="primaryColor"
							bind:value={primary}
							class="h-9 w-16 rounded border border-line"
						/>
						<!-- A7 pairs the swatch with the hex. A native colour input can
						     only be dragged, and an operator arrives holding a brand hex
						     from a style guide — so the one interaction this screen exists
						     for was the one it did not offer. Bound to the same value, so
						     either control moves the readout and the form still posts one
						     field. No `name`: the swatch above is what submits.
						     Not a `Field` of its own — it labels nothing new, it is a
						     second way into the same one. -->
						<input
							type="text"
							data-testid="branding-primary-hex"
							bind:value={primary}
							spellcheck="false"
							aria-label={m.admin_branding_hex()}
							class="mono w-28 rounded border border-line bg-panel px-2 py-1.5 text-sm"
						/>
					</div>
				</Field>

				<Field label={m.admin_color_surface()}>
					<div class="flex items-center gap-2">
						<input
							type="color"
							data-testid="branding-surface-color"
							name="surfaceColor"
							bind:value={surface}
							class="h-9 w-16 rounded border border-line"
						/>
						<!-- The same pairing, and the same reasons, for the second half of
						     the measured pair. -->
						<input
							type="text"
							data-testid="branding-surface-hex"
							bind:value={surface}
							spellcheck="false"
							aria-label={m.admin_branding_hex()}
							class="mono w-28 rounded border border-line bg-panel px-2 py-1.5 text-sm"
						/>
					</div>
				</Field>

				<!-- §9.6's one new mechanism. `data-passes` carries the verdict for the
				     suite, because the number alone cannot be asserted stably — it moves
				     with the picker — and the verdict is what the operator is being told.
				     With no JavaScript this renders the saved pair's ratio, which is
				     still true, just not live.
				     A badge rather than a sentence, corrected in phase 6 against A7,
				     which draws the readout as a green `5.4:1` beside the field. The
				     failing state was already loud; the passing one was grey prose, so
				     the mechanism §9.6 calls this screen's only new one said nothing at
				     all in the case it is in almost all of the time. A10's rule decides
				     the rest: non-neutral badges carry a glyph, and tone decides the
				     shape. -->
				<p data-testid="branding-contrast" data-passes={passes} class="flex items-center gap-2">
					<Badge tone={passes ? 'ok' : 'danger'} icon={passes ? Check : OctagonAlert}>
						{m.admin_branding_contrast({ ratio: ratio.toFixed(2) })}
					</Badge>
					{#if !passes}
						<span class="text-sm text-danger">
							{m.admin_branding_contrast_fails({ target: WCAG_AA_TEXT.toFixed(1) })}
						</span>
					{/if}
				</p>

				<Field label={m.admin_color_ink()}>
					<input
						type="color"
						data-testid="branding-ink-color"
						name="inkColor"
						value={data.branding.inkColor}
						class="h-9 w-16 rounded border border-line"
					/>
				</Field>

				<Field label={m.admin_branding_action_color()} hint={m.admin_branding_action_color_hint()}>
					<div class="flex items-center gap-2">
						<!-- The colour input always posts one. "Same as accent" is the
						     checkbox's to say, so a stored null survives a save. -->
						<input
							type="color"
							data-testid="branding-action-color"
							name="actionColor"
							bind:value={action}
							disabled={sameAsAccent}
							class="h-9 w-16 rounded border border-line disabled:opacity-50"
						/>
					</div>
				</Field>
				<label class="flex items-center gap-2 text-sm">
					<input
						type="checkbox"
						data-testid="branding-action-same"
						name="actionSameAsAccent"
						bind:checked={sameAsAccent}
					/>
					{m.admin_branding_action_same()}
				</label>
			</div>
		</Panel>

		<Panel title={m.admin_branding_shape()}>
			<div class="grid gap-4">
				<Field label={m.admin_branding_corner_style()} hint={m.admin_branding_corner_style_hint()}>
					<Select name="cornerStyle" data-testid="branding-corner-style">
						<option value="soft" selected={data.branding.cornerStyle === 'soft'}>
							{m.admin_branding_corner_soft()}
						</option>
						<option value="crisp" selected={data.branding.cornerStyle === 'crisp'}>
							{m.admin_branding_corner_crisp()}
						</option>
					</Select>
				</Field>

				<Field label={m.admin_branding_body_weight()} hint={m.admin_branding_body_weight_hint()}>
					<Select name="bodyWeight" data-testid="branding-body-weight">
						<option value="regular" selected={data.branding.bodyWeight === 'regular'}>
							{m.admin_branding_body_weight_regular()}
						</option>
						<option value="light" selected={data.branding.bodyWeight === 'light'}>
							{m.admin_branding_body_weight_light()}
						</option>
					</Select>
				</Field>
			</div>
		</Panel>

		<Panel title={m.admin_branding_typeface()} description={m.admin_branding_typeface_hint()}>
			<div class="grid gap-3">
				{#each FONT_WEIGHTS as weight (weight)}
					{@const stored = data.branding.fontWeights.includes(weight)}
					<div class="grid items-center gap-2 sm:grid-cols-[6rem_minmax(0,1fr)_auto]">
						<span class="text-sm font-medium text-ink">
							{m.admin_branding_font_weight({ weight })}
						</span>
						<input
							type="file"
							data-testid="branding-font-{weight}"
							name="font{weight}"
							accept=".woff2,.woff,.ttf,.otf,font/woff2,font/woff,font/ttf,font/otf"
							aria-label={m.admin_branding_font_weight({ weight })}
							class="text-sm"
						/>
						{#if stored}
							<label class="flex items-center gap-2 text-sm text-ink-muted">
								<input type="checkbox" name="removeFont{weight}" />
								{m.admin_branding_font_remove({ weight })}
							</label>
						{:else}
							<span class="text-sm text-ink-muted">{m.admin_branding_font_none()}</span>
						{/if}
					</div>
				{/each}

				{#if form?.field && form.field.startsWith('font')}
					<p data-testid="branding-font-error" class="text-sm text-danger">
						{m.admin_branding_font_error()}
					</p>
				{/if}

				<p class="text-sm text-ink-muted" data-testid="branding-font-licence">
					{m.admin_branding_typeface_licence()}
				</p>
			</div>
		</Panel>

		<Panel title={m.admin_branding_logos()}>
			<div class="grid gap-4">
				<Field label={m.admin_logo()}>
					<!-- A7 draws the current logo as a preview tile beside a dashed
					     replacement target, where this was a bare "Choose File / No file
					     chosen". `FileDropzone` is the document editor's, extracted when
					     this became its second copy. -->
					<div class="flex flex-wrap items-stretch gap-3">
						<div
							class="flex w-40 shrink-0 items-center justify-center rounded-md border border-line
								bg-panel-muted px-3 py-4"
						>
							{#if data.branding.hasLogo}
								<img
									src="/api/branding/logo"
									alt={data.branding.organizationName}
									class="max-h-10 w-auto"
								/>
							{:else}
								<span class="text-sm text-ink-muted">{m.admin_branding_logo_none()}</span>
							{/if}
						</div>

						<FileDropzone class="flex-1">
							<span>
								{m.admin_branding_logo_replace()}
								<span class="text-ink-muted">· {m.admin_branding_logo_hint()}</span>
							</span>
							<input
								type="file"
								data-testid="branding-logo"
								name="logo"
								accept="image/png,image/svg+xml,image/webp"
							/>
						</FileDropzone>
					</div>
				</Field>

				<Field label={m.admin_branding_logo_dark()} hint={m.admin_branding_logo_dark_hint()}>
					<div class="flex flex-wrap items-stretch gap-3">
						<!-- The dark ramp's canvas whatever the console's own mode: this
						     logo is only ever shown on a dark ground, so that is the
						     ground to judge it on. -->
						<div
							class="flex w-40 shrink-0 items-center justify-center rounded-md border border-line
								px-3 py-4"
							style="background: var(--ui-dark-canvas)"
						>
							{#if data.branding.hasDarkLogo}
								<img
									src="/api/branding/logo-dark"
									alt={data.branding.organizationName}
									class="max-h-10 w-auto"
								/>
							{:else}
								<span class="text-sm" style="color: var(--ui-dark-ink-muted)">
									{m.admin_branding_logo_none()}
								</span>
							{/if}
						</div>

						<FileDropzone class="flex-1">
							<span>
								{m.admin_branding_logo_replace()}
								<span class="text-ink-muted">· {m.admin_branding_logo_hint()}</span>
							</span>
							<input
								type="file"
								data-testid="branding-logo-dark"
								name="logoDark"
								accept="image/png,image/svg+xml,image/webp"
							/>
						</FileDropzone>
					</div>
				</Field>

				{#if data.branding.hasDarkLogo}
					<label class="flex items-center gap-2 text-sm">
						<input type="checkbox" name="removeLogoDark" data-testid="branding-logo-dark-remove" />
						{m.admin_branding_logo_dark_remove()}
					</label>
				{/if}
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
						value={data.branding.securityContactEmail ?? ''}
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
						value={data.branding.vulnerabilityPolicyUrl ?? ''}
						placeholder={m.admin_placeholder_vulnerability_policy_url()}
					/>
				</Field>

				<Field label={m.admin_branding_status_page()} hint={m.admin_branding_status_page_hint()}>
					<Input
						type="url"
						data-testid="branding-status-page"
						name="statusPageUrl"
						value={data.branding.statusPageUrl ?? ''}
						placeholder={m.admin_placeholder_status_page_url()}
					/>
				</Field>

				<p class="text-sm text-ink-muted" data-testid="branding-security-expires">
					<!-- The three states `securityTxt()` publishes in: nothing without a
					     contact, nothing once the expiry has passed. -->
					{#if !data.branding.securityContactEmail}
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

		{#if form?.field && !refusedIssues && (form.message || !form.field.startsWith('font'))}
			<!-- An upload's refusal arrives as its own sentence; anything else is a
			     value the stored shape would not take. A typeface slot without a
			     sentence is explained beside the slots, not here. -->
			<p data-testid="branding-error" class="text-sm text-danger">
				{form.message ?? m.admin_branding_error_invalid()}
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
				{data.updatedAt
					? m.admin_last_saved({ at: formatDateTime(data.updatedAt, data.locale) })
					: m.admin_never_saved()}
			</span>
		</div>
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
