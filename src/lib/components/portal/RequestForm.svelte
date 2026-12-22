<script lang="ts">
	import FieldError from '#lib/components/portal/FieldError.svelte';
	import { tick } from 'svelte';
	import { enhance, type SubmitFunction } from '$app/forms';
	import type { RequestGroup } from '#lib/portal/request-groups.ts';
	import Button from '#lib/components/ui/Button.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import AccessPill from './AccessPill.svelte';
	import ChoiceCard from './ChoiceCard.svelte';
	import PortalField from './PortalField.svelte';
	import { PORTAL_INPUT_CLASS } from './styles';

	let {
		groups,
		preselected,
		refused,
		refusesPersonalEmail,
		privacyUrl
	}: {
		groups: RequestGroup[];
		preselected: string | null;
		/** What the visitor sent last time, when the server refused it. */
		refused: {
			field: string;
			/** Refused for a control character, which only a hand-made request sends. */
			control?: true;
			documents: string[];
			everything: boolean;
			email: string;
			name: string;
			company: string;
			justification: string;
		} | null;
		refusesPersonalEmail: boolean;
		privacyUrl: string | null;
	} = $props();

	const id = $props.id();

	// The page draws this form only while something is requestable, so there is
	// always a document to name and "everything" is never the only way to ask.
	let everythingChecked = $derived(refused ? refused.everything : false);
	let hasNda = $derived(groups.some((group) => group.documents.some((doc) => doc.tier === 'nda')));
	let scopeError = $derived(refused?.field === 'scope');

	// Ids rather than order: what is said about the group is whichever of these
	// is drawn, hint first, error last, the order they are read in.
	let groupDescribedBy = $derived(
		[`${id}-need-hint`, hasNda ? `${id}-need-nda` : null, scopeError ? `${id}-need-error` : null]
			.filter(Boolean)
			.join(' ')
	);

	// Without script the refused page loads afresh and a screen reader starts
	// at the top with the error in view; enhanced, nothing moves and nothing is
	// said. So focus goes to what was refused, whose description carries the
	// error: the first choice for an empty scope, the message itself for a
	// throttled one (no field is wrong), otherwise the invalid field.
	const focusRefusal: SubmitFunction = () => {
		return async ({ result, update, formElement }) => {
			await update();
			if (result.type !== 'failure') return;
			await tick();
			const field = result.data?.field;
			const target =
				field === 'scope'
					? formElement.querySelector<HTMLElement>('input[type="checkbox"]')
					: field === 'throttled'
						? formElement.querySelector<HTMLElement>(`#${id}-throttled`)
						: formElement.querySelector<HTMLElement>('[aria-invalid="true"]');
			target?.focus();
		};
	};

	function fieldError(field: string): string | null {
		if (refused?.field !== field) return null;
		if (refused.control) return m.portal_error_control_characters();
		if (field === 'email') return m.request_error_email();
		// The one optional field: it can only be too long, never missing.
		if (field === 'justification') return m.portal_request_error_purpose();
		// Filled in and still refused: past the length the watermark prints.
		if ((field === 'name' || field === 'company') && refused[field].trim().length > 0)
			return m.portal_request_error_length();
		return m.request_error_required();
	}
</script>

{#snippet emailHint()}
	{m.portal_request_email_hint()}
	{#if refusesPersonalEmail}
		<span data-testid="request-personal-email-notice">{m.portal_request_personal_email()}</span>
	{/if}
{/snippet}

<form method="POST" action="?/request" use:enhance={focusRefusal} class="grid gap-12">
	<!-- Not a labelled region: the group inside carries the name, and a
	     labelled section around it had it announced twice on the way in. -->
	<section>
		<h2 id="{id}-need" class="p-group">{m.portal_request_need_title()}</h2>
		<p id="{id}-need-hint" class="mt-1 mb-4 p-small text-ink-muted">
			{m.portal_request_need_hint()}
		</p>
		<!-- "Everything" first, so nobody passes forty documents to find it. Then a
		     plain list however long it gets: no inner scroll area, no filter and
		     nothing folded away, so every row is reached by Tab in the order it is
		     read. -->
		<div
			role="group"
			aria-labelledby="{id}-need"
			aria-describedby={groupDescribedBy}
			class="grid gap-6"
		>
			<ChoiceCard
				name="everything"
				value="on"
				checked={everythingChecked}
				title={m.portal_request_everything_title()}
				description={m.portal_request_everything_description()}
				data-testid="request-everything"
				aria-describedby={scopeError ? `${id}-need-error` : undefined}
			/>
			{#each groups as group (group.id)}
				<div role="group" aria-labelledby="{id}-group-{group.id}" data-testid="request-group">
					<h3
						id="{id}-group-{group.id}"
						lang={group.lang ?? undefined}
						class="mb-2 font-medium text-ink wrap-anywhere"
					>
						{group.name ?? m.portal_request_need_other()}
					</h3>
					<div
						class="divide-y divide-line overflow-hidden rounded-[var(--ui-radius)] border border-line-strong bg-panel"
					>
						{#each group.documents as doc (doc.id)}
							<ChoiceCard
								compact
								name="documents"
								value={doc.id}
								checked={refused ? refused.documents.includes(doc.id) : doc.id === preselected}
								title={doc.title}
								description={doc.summary ?? undefined}
								data-testid="request-document-{doc.slug}"
								aria-describedby={scopeError ? `${id}-need-error` : undefined}
							>
								<AccessPill tier={doc.tier} where="request" />
							</ChoiceCard>
						{/each}
					</div>
				</div>
			{/each}
		</div>
		{#if hasNda}
			<p id="{id}-need-nda" data-testid="request-nda-note" class="mt-3 p-small text-ink-muted">
				{m.portal_request_nda_note()}
			</p>
		{/if}
		{#if scopeError}
			<!-- A circle, not the warning triangle: a field error is not a notice
			     (spec §8, NOTICE-GLYPH-COLLISION). -->
			<FieldError id="{id}-need-error" data-testid="request-error-scope" class="mt-3">
				{m.portal_request_error_scope()}
			</FieldError>
		{/if}
	</section>

	<section aria-labelledby="{id}-who" aria-describedby="{id}-who-hint" class="grid gap-5">
		<div>
			<h2 id="{id}-who" class="p-group">{m.portal_request_who_title()}</h2>
			<p id="{id}-who-hint" class="mt-1 p-small text-ink-muted">{m.portal_request_who_hint()}</p>
		</div>

		<PortalField label={m.request_email()} hint={emailHint} error={fieldError('email')}>
			{#snippet children({ id: fieldId, describedBy, invalid })}
				<input
					id={fieldId}
					type="email"
					name="email"
					value={refused?.email ?? ''}
					required
					autocomplete="email"
					aria-describedby={describedBy}
					aria-invalid={invalid ? 'true' : undefined}
					data-testid="request-email"
					class={PORTAL_INPUT_CLASS}
				/>
			{/snippet}
		</PortalField>

		<div class="grid gap-5 min-[640px]:grid-cols-2 min-[640px]:gap-4">
			<PortalField label={m.portal_request_name()} error={fieldError('name')}>
				{#snippet children({ id: fieldId, describedBy, invalid })}
					<input
						id={fieldId}
						name="name"
						value={refused?.name ?? ''}
						required
						maxlength={200}
						autocomplete="name"
						aria-describedby={describedBy}
						aria-invalid={invalid ? 'true' : undefined}
						class={PORTAL_INPUT_CLASS}
					/>
				{/snippet}
			</PortalField>

			<PortalField label={m.request_company()} error={fieldError('company')}>
				{#snippet children({ id: fieldId, describedBy, invalid })}
					<input
						id={fieldId}
						name="company"
						value={refused?.company ?? ''}
						required
						maxlength={200}
						autocomplete="organization"
						aria-describedby={describedBy}
						aria-invalid={invalid ? 'true' : undefined}
						class={PORTAL_INPUT_CLASS}
					/>
				{/snippet}
			</PortalField>
		</div>

		<!-- No placeholder: the example lives in the hint, where it stays visible
		     while the visitor types and is read out with the field. -->
		<PortalField
			label={m.portal_request_purpose()}
			hint={m.portal_request_purpose_hint()}
			error={fieldError('justification')}
			optional
		>
			{#snippet children({ id: fieldId, describedBy, invalid })}
				<!-- The server's limit, stated to the browser too; the error above is
				     for what gets past it (a paste into a scripted form, no script). -->
				<textarea
					id={fieldId}
					name="justification"
					rows="3"
					maxlength={2000}
					value={refused?.justification ?? ''}
					aria-describedby={describedBy}
					aria-invalid={invalid ? 'true' : undefined}
					class={PORTAL_INPUT_CLASS}></textarea>
			{/snippet}
		</PortalField>
	</section>

	<div class="grid gap-4">
		{#if refused?.field === 'throttled'}
			<FieldError id="{id}-throttled" tabindex={-1} data-testid="request-throttled">
				{m.request_error_throttled()}
			</FieldError>
		{/if}
		<div class="flex flex-wrap items-center gap-x-5 gap-y-3">
			<Button type="submit" variant="action" data-testid="request-submit">
				{m.request_submit()}
			</Button>
			<p data-testid="request-privacy" class="max-w-[44ch] p-small text-ink-muted">
				{m.portal_request_privacy()}
				{#if privacyUrl}
					<a href={privacyUrl} rel="noreferrer noopener external" class="p-link">
						{m.portal_request_privacy_link()}
					</a>
				{/if}
			</p>
		</div>
	</div>
</form>
