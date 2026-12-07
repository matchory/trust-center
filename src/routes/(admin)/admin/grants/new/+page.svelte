<script lang="ts">
	import { enhance } from '$app/forms';
	import Button from '#lib/components/ui/Button.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import Select from '#lib/components/ui/Select.svelte';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const TIER_LABEL: Record<string, () => string> = {
		request: () => m.request_tier_request(),
		nda: () => m.request_tier_nda()
	};
</script>

<PageHeader
	title={`${m.nav_grants()} · ${m.admin_invite()}`}
	description={m.admin_invite_intro()}
	back={{ href: localizePath('/admin/grants', data.locale), label: m.nav_grants() }}
/>

<form method="POST" use:enhance class="grid max-w-2xl gap-4">
	<Panel>
		<div class="grid gap-4">
			<Field label={m.admin_invite_email()}>
				<Input data-testid="invite-email" name="email" type="email" required autocomplete="off" />
			</Field>

			<Field label={m.admin_name()} hint={m.admin_invite_identity_hint()}>
				<Input data-testid="invite-name" name="name" autocomplete="off" />
			</Field>

			<Field label={m.admin_company()}>
				<Input data-testid="invite-company" name="company" autocomplete="off" />
			</Field>

			<Field label={m.admin_invite_locale()}>
				<Select data-testid="invite-locale" name="locale">
					{#each data.locales as locale (locale)}
						<option value={locale} selected={locale === data.defaultLocale}>{locale}</option>
					{/each}
				</Select>
			</Field>

			<fieldset class="grid gap-1">
				<legend class="mb-1 text-sm font-medium">{m.admin_scope()}</legend>

				{#each data.tiers as tier (tier)}
					<label class="flex items-center gap-2 text-sm">
						<input type="checkbox" name="tiers" value={tier} data-testid="invite-tier-{tier}" />
						<span>{TIER_LABEL[tier]?.() ?? tier}</span>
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
						{m.admin_requirement_no_default()}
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
						<span>{group.names[data.locale] ?? group.slug}</span>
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

			{#if form?.field === 'email'}
				<p data-testid="invite-error" class="text-sm text-danger">{m.admin_invite_error_email()}</p>
			{:else if form?.field && form.field !== 'deny'}
				<!-- `deny` is not something the operator typed wrong, so it gets the
				     warning above and no error line under it. -->
				<p data-testid="invite-error" class="text-sm text-danger">
					{form.message === 'unrenderable'
						? m.admin_requirement_unrenderable()
						: m.admin_invite_error_scope()}
				</p>
			{/if}

			<Button variant="primary" data-testid="invite-send" class="justify-self-start">
				{m.admin_invite_send()}
			</Button>
		</div>
	</Panel>
</form>
