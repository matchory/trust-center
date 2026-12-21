<script lang="ts">
	import { enhance } from '$app/forms';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Select from '#lib/components/ui/Select.svelte';
	import Textarea from '#lib/components/ui/Textarea.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import Badge from '#lib/components/ui/Badge.svelte';
	import ConfirmAction from '#lib/components/admin/ConfirmAction.svelte';
	import { testSendFailure } from '#lib/admin/failure-reasons.ts';
	import { endpointDisabledReason, endpointFormatLabel } from '#lib/admin/words.ts';
	import { m } from '#lib/paraglide/messages.js';
	import EgressOffNotice from '../EgressOffNotice.svelte';
	import EndpointFormError from '../EndpointFormError.svelte';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	/**
	 * The saved name and URL, each through a derived of its own: `Input` keeps
	 * a typed value only until the expression feeding it is read again, and
	 * `data.endpoint` is a new object after every submit on this page (enabling,
	 * the secret's forms), which would put the saved value back over an edit
	 * not saved yet. A string compares equal to itself, so an unchanged value
	 * moves nothing.
	 */
	let savedName = $derived(data.endpoint.name);
	let savedUrl = $derived(data.endpoint.url);
</script>

<PageHeader
	title={data.endpoint.name}
	description={m.admin_integrations_secret_version({ version: data.endpoint.secretVersion })}
/>

<EgressOffNotice enabled={data.egressEnabled} />

<!-- The operator chooses what their channel contains; they are told what they
     are choosing (spec §9.1). -->
{#each data.highFrequency as entry (entry.pattern)}
	<p
		data-testid="endpoint-high-frequency"
		class="mb-4 rounded-md border border-warn bg-warn-surface p-3 text-sm text-warn"
	>
		{m.admin_integrations_high_frequency({
			pattern: entry.pattern,
			count: entry.weekly,
			threshold: data.threshold
		})}
	</p>
{/each}

<form method="POST" action="?/save" use:enhance={guardSubmit} class="mb-8 grid max-w-2xl gap-3">
	<Panel>
		<div class="grid gap-3">
			<Field label={m.admin_integrations_name()}>
				<Input data-testid="endpoint-name" name="name" value={savedName} required />
			</Field>

			<!-- The full URL appears here and on no other page: this is the form that
			     edits it (spec §11). -->
			<Field label={m.admin_integrations_url()}>
				<Input data-testid="endpoint-url" name="url" type="url" value={savedUrl} required />
			</Field>

			<Field label={m.admin_integrations_format()}>
				<Select data-testid="endpoint-format" name="format">
					{#each data.formats as format (format)}
						<option value={format} selected={format === data.endpoint.format}>
							{endpointFormatLabel(format)}
						</option>
					{/each}
				</Select>
			</Field>

			<Field label={m.admin_integrations_patterns()}>
				<Textarea
					data-testid="endpoint-patterns"
					name="patterns"
					rows={4}
					required
					class="font-mono text-sm"
					value={data.endpoint.patterns.join('\n')}
				/>
				<span class="text-sm text-ink-muted">{m.admin_integrations_patterns_hint()}</span>
			</Field>

			<EndpointFormError field={form?.field} />

			{#if form?.saved}
				<p data-testid="endpoint-saved" class="text-sm text-ok">{m.admin_saved()}</p>
			{/if}

			<Button variant="primary" data-testid="endpoint-save" class="justify-self-start">
				{m.admin_save()}
			</Button>
		</div>
	</Panel>
</form>

<div class="mb-8 grid max-w-2xl gap-3">
	<Panel title={m.admin_integrations_delivery()}>
		<div class="grid gap-3">
			{#if data.endpoint.enabled}
				<form method="POST" action="?/disable" use:enhance={guardSubmit} class="grid gap-2">
					<Field label={m.admin_integrations_disable_reason()}>
						<Input data-testid="endpoint-disable-reason" name="reason" />
					</Field>
					<Button data-testid="endpoint-disable" class="justify-self-start">
						{m.admin_integrations_disable()}
					</Button>
				</form>
			{:else}
				{#if data.endpoint.disabledReason}
					<p data-testid="endpoint-disabled-reason" class="text-sm text-danger">
						{endpointDisabledReason(data.endpoint.disabledReason)}
					</p>
				{/if}

				<!-- Skip first: a channel flooded with a day of stale notices is worse
				     than a gap (spec §5.5). No count beside it: a disabled endpoint is
				     left out of fan-out, so the pending rows understate what is skipped. -->
				<form
					method="POST"
					action="?/enable"
					use:enhance={guardSubmit}
					class="flex flex-wrap gap-3"
				>
					<input type="hidden" name="skipBacklog" value="true" />
					<Button variant="primary" data-testid="endpoint-enable-skip">
						{m.admin_integrations_enable_skip()}
					</Button>
				</form>
				<form method="POST" action="?/enable" use:enhance={guardSubmit}>
					<Button data-testid="endpoint-enable-catch-up">
						{m.admin_integrations_enable_catch_up()}
					</Button>
				</form>
			{/if}
		</div>
	</Panel>
</div>

<!-- Only what this deployment can do: with no signing key there is no secret
     to rotate or reveal, and with egress off a test event would only be
     refused, which the notice above already says. -->
{#if data.signingKeyConfigured || data.egressEnabled}
	<div class="mb-8 grid max-w-2xl gap-3">
		<Panel title={m.admin_integrations_secret_panel()}>
			<div class="grid gap-3">
				<div class="flex flex-wrap items-start gap-3">
					{#if data.signingKeyConfigured}
						<form method="POST" action="?/reveal" use:enhance={guardSubmit}>
							<Button data-testid="endpoint-reveal">
								{m.admin_integrations_reveal()}
							</Button>
						</form>
					{/if}
					{#if data.egressEnabled}
						<form method="POST" action="?/test" use:enhance={guardSubmit}>
							<Button data-testid="endpoint-test">
								{m.admin_integrations_test()}
							</Button>
						</form>
					{/if}
					{#if data.signingKeyConfigured}
						<ConfirmAction
							action="?/rotate"
							testId="endpoint-rotate"
							label={m.admin_integrations_rotate()}
							sentence={m.admin_integrations_rotate_confirm()}
						/>
					{/if}
				</div>

				{#if form?.secretVersion}
					<p data-testid="endpoint-secret-version" class="text-sm text-ok">
						{m.admin_integrations_secret_version({ version: form.secretVersion })}
					</p>
				{/if}

				{#if form?.secret}
					<!-- Revealed by an action, never carried in the page's load payload. -->
					<p data-testid="endpoint-secret" class="font-mono text-sm break-all">{form.secret}</p>
				{/if}

				{#if form?.test}
					<Badge
						tone={form.test.reason === null ? 'ok' : 'danger'}
						data-testid="endpoint-test-result"
					>
						{form.test.reason === null
							? m.admin_integrations_test_ok({ status: form.test.statusCode ?? 0 })
							: testSendFailure(form.test.reason, form.test.statusCode)}
					</Badge>
				{/if}
			</div>
		</Panel>
	</div>
{/if}

{#if !data.signingKeyConfigured}
	<p class="mb-8 max-w-2xl text-sm text-ink-muted" data-testid="endpoint-secret-missing">
		{m.admin_integrations_secret_missing()}
	</p>
{/if}

<ConfirmAction
	action="?/delete"
	testId="endpoint-delete"
	label={m.admin_integrations_delete()}
	sentence={m.admin_integrations_delete_confirm({ name: savedName })}
/>
