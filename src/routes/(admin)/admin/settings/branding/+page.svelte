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

	// svelte-ignore state_referenced_locally
	let primary = $state(data.branding.primaryColor);
	// svelte-ignore state_referenced_locally
	let surface = $state(data.branding.surfaceColor);
	// svelte-ignore state_referenced_locally
	let sameAsAccent = $state(data.branding.actionColor === null);
	// svelte-ignore state_referenced_locally
	let action = $state(data.branding.actionColor ?? data.branding.primaryColor);

	let refusedIssues = $derived(
		(form as { issues?: { field: string; message: string }[] } | null)?.issues
	);
	let issues = $derived(refusedIssues ?? data.issues);

	let ratio = $derived(contrastRatio(primary, surface));
	let passes = $derived(ratio >= WCAG_AA_TEXT);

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

<div class="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
	<form method="POST" enctype="multipart/form-data" use:enhance={guardSubmit} class="grid gap-4">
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
					<Input type="url" name="imprintUrl" value={data.branding.imprintUrl ?? ''} />
				</Field>

				<Field label={m.portal_privacy()}>
					<Input type="url" name="privacyUrl" value={data.branding.privacyUrl ?? ''} />
				</Field>

				<Field label={m.admin_contact_email()}>
					<Input type="email" name="contactEmail" value={data.branding.contactEmail ?? ''} />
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
					/>
				</Field>

				<Field label={m.admin_branding_status_page()} hint={m.admin_branding_status_page_hint()}>
					<Input
						type="url"
						data-testid="branding-status-page"
						name="statusPageUrl"
						value={data.branding.statusPageUrl ?? ''}
					/>
				</Field>

				<p class="text-sm text-ink-muted" data-testid="branding-security-expires">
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
			<p data-testid="branding-error" class="text-sm text-danger">
				{form.message ?? m.admin_branding_error_invalid()}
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
				{data.updatedAt
					? m.admin_last_saved({ at: formatDateTime(data.updatedAt, data.locale) })
					: m.admin_never_saved()}
			</span>
		</div>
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
