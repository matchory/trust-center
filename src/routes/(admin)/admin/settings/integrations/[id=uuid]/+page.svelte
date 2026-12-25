<script lang="ts">
	import { enhance } from '$app/forms';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Textarea from '#lib/components/ui/Textarea.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import ConfirmAction from '#lib/components/admin/ConfirmAction.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import EgressOffNotice from '#lib/components/admin/egress/EgressOffNotice.svelte';
	import EndpointDelivery from '#lib/components/admin/egress/EndpointDelivery.svelte';
	import TestResult from '#lib/components/admin/egress/TestResult.svelte';
	import EndpointFormError from '#lib/components/admin/egress/EndpointFormError.svelte';
	import { FORM_ERRORS } from '../form-errors';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

<PageHeader
	title={data.endpoint.name}
	description={m.admin_integrations_secret_version({ version: data.endpoint.secretVersion })}
/>

<EgressOffNotice enabled={data.egressEnabled} />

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
				<Input data-testid="endpoint-name" name="name" value={data.endpoint.name} required />
			</Field>

			<Field label={m.admin_integrations_url()}>
				<Input
					data-testid="endpoint-url"
					name="url"
					type="url"
					value={data.endpoint.url}
					required
				/>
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

			<EndpointFormError field={form?.field} messages={FORM_ERRORS} testId="endpoint-error" />

			{#if form?.saved}
				<p data-testid="endpoint-saved" class="text-sm text-ok">{m.admin_saved()}</p>
			{/if}

			<Button variant="primary" data-testid="endpoint-save" class="justify-self-start">
				{m.admin_save()}
			</Button>
		</div>
	</Panel>
</form>

<EndpointDelivery enabled={data.endpoint.enabled} disabledReason={data.endpoint.disabledReason} />

{#if data.signingKeyConfigured || data.egressEnabled}
	<div class="mb-8 grid max-w-2xl gap-3">
		<Panel
			title={data.signingKeyConfigured && data.egressEnabled
				? m.admin_integrations_secret_panel()
				: data.signingKeyConfigured
					? m.admin_integrations_signature_panel()
					: m.admin_integrations_test_panel()}
		>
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
					<p data-testid="endpoint-secret" class="font-mono text-sm wrap-anywhere">{form.secret}</p>
				{/if}

				{#if form?.test}
					<TestResult result={form.test} />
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
	sentence={m.admin_integrations_delete_confirm({ name: data.endpoint.name })}
/>
