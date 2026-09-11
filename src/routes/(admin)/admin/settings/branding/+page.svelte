<script lang="ts">
	import { enhance } from '$app/forms';
	import Field from '$lib/components/ui/Field.svelte';
	import Input from '$lib/components/ui/Input.svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import Panel from '$lib/components/ui/Panel.svelte';
	import PageHeader from '$lib/components/ui/PageHeader.svelte';
	import Notice from '$lib/components/ui/Notice.svelte';
	import Badge from '$lib/components/ui/Badge.svelte';
	import Check from '@lucide/svelte/icons/check';
	import Ban from '@lucide/svelte/icons/ban';
	import OctagonAlert from '@lucide/svelte/icons/octagon-alert';
	import { contrastRatio, WCAG_AA_TEXT } from '$lib/contrast';
	import { formatDateTime } from '$lib/format';
	import { localizePath } from '$lib/i18n/locale';
	import { m } from '$lib/paraglide/messages.js';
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

	// The operator's brand colour as *text on their own portal's surface*, which
	// is the pair §2.4 measures and the pair a reader actually has to resolve.
	// Not against the console: this page changes nothing here (see the copy
	// below).
	// Whether a file is currently over the logo dropzone. One flag, not a
	// per-locale one as on the document editor: there is a single logo.
	let dropping = $state(false);

	let ratio = $derived(contrastRatio(primary, surface));
	let passes = $derived(ratio >= WCAG_AA_TEXT);
</script>

<PageHeader title={m.admin_branding()} />

<!-- A7 lays this screen out in two columns, with "What this affects" as a right
     rail rather than a panel below the fold. It is what an operator checks
     *while* changing a colour — the boundary between the portal and this
     console — so it belongs beside the fields, not under them. -->
<div class="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
	<!-- No `max-w-lg`: the grid column is the measure now, and A7 draws these
	     fields spanning their panel. -->
	<form method="POST" enctype="multipart/form-data" use:enhance class="grid gap-4">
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

				<Field label={m.admin_logo()}>
					<!-- A7 draws the current logo as a preview tile beside a dashed
					     replacement target, where this was a bare "Choose File / No file
					     chosen". The dropzone is the document editor's, for the same
					     reason it is written that way there: the target wraps the real
					     `<input type="file">` rather than replacing it, so with no
					     JavaScript the control still works and the test id never moved. -->
					<div class="flex flex-wrap items-stretch gap-3">
						<div
							class="flex w-40 shrink-0 items-center justify-center rounded-md border border-line
								bg-panel-muted px-3 py-4"
						>
							{#if data.branding.logoStorageKey}
								<img
									src="/api/branding/logo"
									alt={data.branding.organizationName}
									class="max-h-10 w-auto"
								/>
							{:else}
								<span class="text-sm text-ink-muted">{m.admin_branding_logo_none()}</span>
							{/if}
						</div>

						<label
							class="grid flex-1 gap-1 rounded-md border border-dashed px-3 py-4 text-sm
								{dropping ? 'border-accent bg-accent-surface' : 'border-line'}"
							ondragover={(event) => {
								event.preventDefault();
								dropping = true;
							}}
							ondragleave={() => (dropping = false)}
							ondrop={(event) => {
								event.preventDefault();
								dropping = false;
								const input = event.currentTarget.querySelector('input[type=file]');
								if (input instanceof HTMLInputElement && event.dataTransfer)
									input.files = event.dataTransfer.files;
							}}
						>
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
						</label>
					</div>
				</Field>
			</div>
		</Panel>

		<Panel title={m.admin_branding_appearance()}>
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
						name="inkColor"
						value={data.branding.inkColor}
						class="h-9 w-16 rounded border border-line"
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

		{#if form?.message}
			<p data-testid="branding-error" class="text-sm text-danger">{form.message}</p>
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
