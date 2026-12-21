<script lang="ts">
	import { nameOf } from '#lib/admin/names.ts';
	import { enhance } from '$app/forms';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import Button from '#lib/components/ui/Button.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import Select from '#lib/components/ui/Select.svelte';
	import Textarea from '#lib/components/ui/Textarea.svelte';
	import {
		domainCounts,
		MAX_BULK_INVITES,
		MAX_INVITES_PER_HOUR,
		parseInviteAddresses
	} from '#lib/admin/invite-addresses.ts';
	import { endonym, localizePath } from '#lib/i18n/locale.ts';
	import { scopeTierLabel } from '#lib/admin/words.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	// The addresses as the action will read them, for the preview under the
	// field: a paste reaching the wrong company shows up as an unexpected domain
	// before anything is sent (`INVITE-BULK`). Client state, so a browser without
	// JavaScript sends without the preview and still gets the result list.
	let emailText = $state('');
	let pasted = $derived(parseInviteAddresses(emailText));

	// An entry with no `@` has no domain to show; it is refused on its own line
	// of the result instead.
	const byDomain = (addresses: readonly string[]) =>
		domainCounts(addresses)
			.filter(({ domain }) => domain)
			.map(({ domain, count }) => `${domain} (${count})`)
			.join(', ');

	let invited = $derived(
		form?.invited?.filter((row) => row.status === 'invited').map((row) => row.email) ?? []
	);
</script>

<PageHeader
	title={m.admin_invite()}
	description={data.mailOff ? m.admin_invite_intro_mail_off() : m.admin_invite_intro()}
	back={{ href: localizePath('/admin/grants', data.locale), label: m.nav_grants() }}
/>

<!-- The per-address answer to a bulk invitation. Above the form, because it is
     the page's answer to the last submit, and it names every address: partial
     failure is the normal case, and this list is the only place that says which
     of the pasted addresses now hold access. -->
{#if form?.invited}
	<div class="mb-4 max-w-2xl">
		<Panel title={m.admin_invite_results_title()}>
			<div class="grid gap-3 text-sm" data-testid="invite-results">
				<p>
					{m.admin_invite_results_summary({
						invited: invited.length,
						refused: form.invited.length - invited.length
					})}
				</p>
				{#if invited.length > 0}
					<p data-testid="invite-results-domains">
						{m.admin_invite_results_domains({ domains: byDomain(invited) })}
					</p>
				{/if}
				<ul class="grid gap-1">
					{#each form.invited as row (row.email)}
						<li data-testid="invite-result" data-status={row.status} class="grid gap-0.5">
							<span class="font-medium">{row.email}</span>
							<span
								class={(row.status === 'invited' && row.mailQueued) || row.status === 'skipped'
									? 'text-ink-muted'
									: 'text-danger'}
							>
								{#if row.status === 'invited'}
									{row.mailQueued
										? m.admin_invite_result_invited()
										: m.admin_invite_result_invited_no_mail()}
								{:else if row.status === 'skipped'}
									<!-- Not an error: the person already has what the invitation
									     would give, or is waiting for a decision on it. -->
									<span data-testid="invite-skipped-{row.reason}">
										{row.reason === 'holds_grant'
											? m.admin_invite_skipped_grant()
											: m.admin_invite_skipped_request()}
									</span>
								{:else if row.reason === 'invalid'}
									{m.admin_invite_refused_invalid()}
								{:else if row.reason === 'deny'}
									{m.admin_invite_refused_deny({ pattern: row.pattern ?? '' })}
								{:else if row.reason === 'scope'}
									{m.admin_invite_error_scope()}
								{:else if row.reason === 'no_default'}
									{m.admin_invite_no_default()}
								{:else if row.reason === 'unrenderable'}
									{m.admin_invite_unrenderable()}
								{:else}
									{m.admin_invite_refused_failed()}
								{/if}
							</span>
						</li>
					{/each}
				</ul>
			</div>
		</Panel>
	</div>
{/if}

<form
	method="POST"
	use:enhance={guardSubmit}
	onreset={() => (emailText = '')}
	class="grid max-w-2xl gap-4"
>
	<!-- Spent by the first submit: the same form posted twice sends once. A
	     refusal carries the next one, as the page keeps its data then. -->
	<input type="hidden" name="token" value={form?.token ?? data.token} />

	<Panel>
		<div class="grid gap-4">
			<!-- One field for one address or many: one is the single invitation as
			     it always was, several are each invited on their own. -->
			<Field
				label={m.admin_invite_email()}
				hint={m.admin_invite_email_hint({ max: MAX_BULK_INVITES })}
			>
				<Textarea
					data-testid="invite-email"
					name="email"
					rows={3}
					required
					autocomplete="off"
					spellcheck="false"
					oninput={(event) => (emailText = event.currentTarget.value)}
				/>
			</Field>
			{#if pasted.length > 1}
				<p data-testid="invite-preview" class="text-sm text-ink-muted" aria-live="polite">
					{m.admin_invite_preview({ domains: byDomain(pasted) })}
				</p>
			{/if}

			<Field label={m.admin_name()} hint={m.admin_invite_identity_hint()}>
				<Input data-testid="invite-name" name="name" autocomplete="off" />
			</Field>

			<Field label={m.admin_company()}>
				<Input
					data-testid="invite-company"
					name="company"
					autocomplete="off"
					placeholder={m.admin_placeholder_company()}
				/>
			</Field>

			<Field label={m.admin_invite_locale()}>
				<Select data-testid="invite-locale" name="locale">
					{#each data.locales as locale (locale)}
						<option value={locale} selected={locale === data.defaultLocale}>
							{endonym(locale)}
						</option>
					{/each}
				</Select>
			</Field>

			<fieldset class="grid gap-1">
				<legend class="mb-1 text-sm font-medium">{m.admin_scope()}</legend>

				{#each data.tiers as tier (tier)}
					<label class="flex items-center gap-2 text-sm">
						<input type="checkbox" name="tiers" value={tier} data-testid="invite-tier-{tier}" />
						<span>{scopeTierLabel(tier)}</span>
					</label>
				{/each}

				{#each data.documents as doc (doc.id)}
					<label class="flex items-center gap-2 text-sm">
						<input
							type="checkbox"
							name="documentIds"
							value={doc.id}
							data-testid="invite-document-{doc.slug}"
						/>
						<span>{doc.title}</span>
					</label>
				{/each}

				<!-- The gate is the same one a staff approval passes through: nothing
				     here excuses an invitation from an agreement the scope carries. -->
				<span class="mt-1 text-sm text-ink-muted">{m.admin_invite_agreement_hint()}</span>

				{#if data.noDefaultAgreement}
					<span data-testid="invite-no-default" class="text-sm text-warn">
						{m.admin_invite_no_default()}
					</span>
				{/if}
			</fieldset>

			<fieldset class="grid gap-1">
				<legend class="mb-1 text-sm font-medium">{m.admin_decision_groups()}</legend>

				{#if data.groups.length === 0}
					<p class="text-sm text-ink-muted">{m.admin_no_entries()}</p>
				{/if}

				{#each data.groups as group (group.id)}
					<label class="flex items-center gap-2 text-sm">
						<input
							type="checkbox"
							name="groupIds"
							value={group.id}
							data-testid="invite-group-{group.slug}"
						/>
						<span>{nameOf(group.names, data.locale, data.defaultLocale) ?? group.slug}</span>
					</label>
				{/each}
			</fieldset>

			<Field label={m.admin_decision_term_days()}>
				<Input
					type="number"
					min="1"
					max="3650"
					name="termDays"
					value={data.defaultTermDays}
					data-testid="invite-term-days"
				/>
			</Field>

			<!-- A colleague wrote a rule that denies this domain. The invitation is
			     still the operator's to send — §9.3's rules route submissions to a
			     human and they are that human — but not without seeing the block.
			     The checkbox carries the rule's id, so a confirmation cannot clear
			     a different rule written since. -->
			{#if form?.deny}
				<div
					data-testid="invite-deny-warning"
					class="grid gap-2 rounded-md border border-warn bg-warn-surface p-3 text-sm text-warn"
				>
					<strong class="font-medium">{m.admin_deny_title()}</strong>
					<p>{m.admin_deny_body({ pattern: form.deny.pattern })}</p>

					{#if form.deny.note}
						<p data-testid="invite-deny-note">{m.admin_deny_note({ note: form.deny.note })}</p>
					{/if}

					<label class="flex items-center gap-2">
						<input
							type="checkbox"
							name="confirmDenyRuleId"
							value={form.deny.ruleId}
							data-testid="invite-deny-confirm"
							required
						/>
						<span>{m.admin_deny_confirm()}</span>
					</label>
				</div>
			{/if}

			{#if form?.field === 'token' && form.message === 'already_sent'}
				<p data-testid="invite-already-sent" class="text-sm text-danger">
					{m.admin_invite_error_already_sent()}
				</p>
			{:else if form?.field === 'token'}
				<p data-testid="invite-expired" class="text-sm text-danger">
					{m.admin_invite_error_expired()}
				</p>
			{:else if form?.field === 'email' && form.message === 'throttled'}
				<!-- Its own test id: nothing else on the page tells this refusal from
				     a mistyped address. -->
				<p data-testid="invite-throttled" class="text-sm text-danger">
					{m.admin_invite_error_throttled({
						max: MAX_INVITES_PER_HOUR,
						remaining: form.remaining ?? 0
					})}
				</p>
			{:else if form?.field === 'email'}
				<p data-testid="invite-error" class="text-sm text-danger">
					{form.message === 'too_many'
						? m.admin_invite_error_too_many({ max: MAX_BULK_INVITES })
						: m.admin_invite_error_email()}
				</p>
			{:else if form?.field === 'name'}
				<p data-testid="invite-error" class="text-sm text-danger">
					{m.admin_invite_error_name_bulk()}
				</p>
			{:else if form?.field && form.field !== 'deny'}
				<!-- `deny` is not something the operator typed wrong, so it gets the
				     warning above and no error line under it. -->
				<p data-testid="invite-error" class="text-sm text-danger">
					{form.message === 'unrenderable'
						? m.admin_invite_unrenderable()
						: m.admin_invite_error_scope()}
				</p>
			{/if}

			<Button variant="primary" data-testid="invite-send" class="justify-self-start">
				{m.admin_invite_send()}
			</Button>
		</div>
	</Panel>
</form>
