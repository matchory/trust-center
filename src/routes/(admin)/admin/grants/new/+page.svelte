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
	import AddressChips from '#lib/components/admin/AddressChips.svelte';
	import {
		domainCounts,
		MAX_BULK_INVITES,
		MAX_INVITES_PER_HOUR
	} from '#lib/admin/invite-addresses.ts';
	import { endonym, localizePath } from '#lib/i18n/locale.ts';
	import { scopeTierLabel } from '#lib/admin/words.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	// The addresses as chips, for the preview under the field: a paste reaching
	// the wrong company shows up as an unexpected domain before anything is sent
	// (`INVITE-BULK`). Client state, so a browser without JavaScript sends
	// without the preview and still gets the result list.
	let addresses = $state<string[]>([]);
	let selected = $state<string | null>(null);

	/**
	 * Each invitee's own name and company, by address. Kept when a chip is
	 * removed, so an address taken out and put back keeps what was typed for it.
	 * `known` is a person on record: what is stored for them is shown and kept
	 * (`findOrCreateInvitedRequester` never overwrites it), so there is nothing
	 * to type.
	 */
	let invitees = $state<Record<string, { name: string; company: string; known: boolean }>>({});

	type Person = { email: string; name: string; company: string };

	/** The invitation form's lookup endpoint; `null` when it answers nothing usable. */
	async function ask<T>(
		question: { q: string; exclude: string[] } | { emails: string[] },
		signal?: AbortSignal
	) {
		const response = await fetch(localizePath('/admin/grants/new/invitees', data.locale), {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(question),
			signal
		});
		return response.ok ? ((await response.json()) as T) : null;
	}

	// Searching requesters by a fragment is browsing the requester list, which
	// is an admin's; the endpoint refuses it to anyone else, and the field then
	// offers no suggestions rather than asking to be refused.
	const search = $derived(
		data.staff.role === 'admin'
			? async (q: string, exclude: string[], signal: AbortSignal) =>
					(await ask<{ people: Person[] }>({ q, exclude }, signal))?.people ?? []
			: undefined
	);

	/**
	 * New chips' details: what a refused submit sent for them, then what the
	 * server knows, asked once for a whole paste. A known person's stored
	 * details replace them, as they are what the invitation keeps. Otherwise the
	 * company their domain belongs to, where an access rule says it is one,
	 * fills an empty company field; never one the operator has typed into
	 * meanwhile.
	 */
	async function added(fresh: string[]) {
		const unseen = fresh.filter((address) => !invitees[address]);
		if (unseen.length === 0) return;
		for (const address of unseen) {
			const echoed = form?.entered?.find((entry) => entry.email === address);
			invitees[address] = {
				name: echoed?.name ?? '',
				company: echoed?.company ?? '',
				known: false
			};
		}

		const answer = await ask<{
			people: { email: string; known: Person | null; company: string | null }[];
		}>({ emails: unseen }).catch(() => null);
		for (const { email, known, company } of answer?.people ?? []) {
			const current = invitees[email];
			if (!current) continue;
			if (known) {
				invitees[email] = { name: known.name, company: known.company, known: true };
			} else if (company && !current.company) {
				current.company = company;
			}
		}
	}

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
	onreset={() => (invitees = {})}
	class="grid max-w-2xl gap-4"
>
	<!-- Spent by the first submit: the same form posted twice sends once. A
	     refusal carries the next one, as the page keeps its data then. -->
	<input type="hidden" name="token" value={form?.token ?? data.token} />

	<Panel>
		<div class="grid gap-4">
			<!-- One field for one address or many: one is the single invitation as
			     it always was, several are each invited on their own. Each chip is
			     one invitee, with their own name and company. -->
			<AddressChips
				label={m.admin_invite_email()}
				name="email"
				textName="addresses"
				testId="invite-email"
				max={MAX_BULK_INVITES}
				hint={m.admin_invite_email_hint_chips({ max: MAX_BULK_INVITES })}
				plainHint={m.admin_invite_email_hint({ max: MAX_BULK_INVITES })}
				placeholder={m.admin_placeholder_invite_email()}
				initial={form?.entered?.map((entry) => entry.email).join(', ') ?? ''}
				{search}
				bind:addresses
				bind:selected
				chipName={(address) => invitees[address]?.name ?? ''}
				onadd={added}
				detailsLabel={(address) => m.admin_invite_details_title({ address })}
			>
				{#snippet fields(address)}
					<input type="hidden" name="name" value={invitees[address]?.name ?? ''} />
					<input type="hidden" name="company" value={invitees[address]?.company ?? ''} />
				{/snippet}
				{#snippet details(address)}
					{@const invitee = invitees[address]}
					{#if invitee?.known}
						<div class="grid gap-1 text-sm" data-testid="invite-known">
							{#if invitee.name}<span class="text-ink">{invitee.name}</span>{/if}
							{#if invitee.company}<span class="text-ink">{invitee.company}</span>{/if}
							<span class="text-ink-muted">{m.admin_invite_known()}</span>
						</div>
					{:else if invitee}
						<Field label={m.admin_name()} hint={m.admin_invite_identity_hint()}>
							<Input
								data-testid="invite-name"
								value={invitee.name}
								oninput={(event) => (invitee.name = event.currentTarget.value)}
								maxlength={200}
								autocomplete="off"
								placeholder={m.admin_placeholder_person_name()}
							/>
						</Field>
						<Field label={m.admin_company()}>
							<Input
								data-testid="invite-company"
								value={invitee.company}
								oninput={(event) => (invitee.company = event.currentTarget.value)}
								maxlength={200}
								autocomplete="off"
								placeholder={m.admin_placeholder_company()}
							/>
						</Field>
					{/if}
				{/snippet}
			</AddressChips>
			{#if addresses.length > 1}
				<p data-testid="invite-preview" class="text-sm text-ink-muted" aria-live="polite">
					{m.admin_invite_preview({ domains: byDomain(addresses) })}
				</p>
			{/if}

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
						<!-- No standard agreement, nothing NDA-bound can be released: the box
						     is unavailable, with the reason and the way to fix it below. -->
						<input
							type="checkbox"
							name="tiers"
							value={tier}
							data-testid="invite-tier-{tier}"
							disabled={tier === 'nda' && data.noDefaultAgreement}
							aria-describedby={tier === 'nda' && data.noDefaultAgreement
								? 'invite-no-default'
								: undefined}
						/>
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
					<span id="invite-no-default" data-testid="invite-no-default" class="text-sm text-warn">
						{m.admin_invite_no_default_reason()}
						<a
							href={localizePath('/admin/settings/access', data.locale)}
							class="underline underline-offset-4"
						>
							{m.admin_invite_no_default_link()}
						</a>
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
			{:else if form?.field === 'invitee'}
				<p data-testid="invite-error" class="text-sm text-danger">
					{m.admin_invite_error_invitee()}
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
