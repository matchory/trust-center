<script lang="ts">
	import { enhance } from '$app/forms';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import { channelKindLabel } from '#lib/admin/words.ts';
	import ConfirmAction from '#lib/components/admin/ConfirmAction.svelte';
	import EgressOffNotice from '#lib/components/admin/egress/EgressOffNotice.svelte';
	import EndpointDelivery from '#lib/components/admin/egress/EndpointDelivery.svelte';
	import TestResult from '#lib/components/admin/egress/TestResult.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import ChannelFields from '../ChannelFields.svelte';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

<PageHeader title={data.channel.name} description={channelKindLabel(data.channel.kind)} />

<EgressOffNotice enabled={data.egressEnabled} />

<form method="POST" action="?/save" use:enhance={guardSubmit} class="mb-8 grid max-w-2xl gap-3">
	<Panel>
		<div class="grid gap-3">
			<ChannelFields
				name={data.channel.name}
				channel={data.channel.channelId}
				topics={data.channel.topics}
				field={form?.field}
			/>
			{#if form?.saved}
				<p data-testid="channel-saved" class="text-sm text-ok">{m.admin_saved()}</p>
			{/if}
			<Button variant="primary" data-testid="channel-save" class="justify-self-start">
				{m.admin_save()}
			</Button>
		</div>
	</Panel>
</form>

{#if data.egressEnabled}
	<div class="mb-8 grid max-w-2xl gap-3">
		<Panel title={m.admin_channels_test_panel()}>
			<div class="grid gap-3">
				<form method="POST" action="?/test" use:enhance={guardSubmit}>
					<Button data-testid="channel-test">{m.admin_channels_test()}</Button>
				</form>
				{#if form?.test}
					<TestResult result={form.test} />
				{/if}
			</div>
		</Panel>
	</div>
{/if}

<EndpointDelivery enabled={data.channel.enabled} disabledReason={data.channel.disabledReason} />

<ConfirmAction
	action="?/delete"
	testId="channel-delete"
	label={m.admin_channels_delete()}
	sentence={m.admin_channels_delete_confirm({ name: data.channel.name })}
/>
