<script lang="ts">
	import { enhance } from '$app/forms';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import { channelKindLabel, notificationTopicLabel } from '#lib/admin/words.ts';
	import EgressOffNotice from '#lib/components/admin/egress/EgressOffNotice.svelte';
	import EndpointRow from '#lib/components/admin/egress/EndpointRow.svelte';
	import EventsStoppedNotice from '#lib/components/admin/egress/EventsStoppedNotice.svelte';
	import Badge from '#lib/components/ui/Badge.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import Notice from '#lib/components/ui/Notice.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import ChannelFields from './ChannelFields.svelte';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	let listHref = $derived(localizePath('/admin/settings/channels', data.locale));
	// Without JavaScript a refused create answers at the action's address, which has no `?new`.
	let creating = $derived(data.connected && (data.creating || !!form?.field));
</script>

<PageHeader title={m.admin_channels()} description={m.admin_channels_intro()}>
	{#snippet actions()}
		{#if data.connected && !creating}
			<Button variant="primary" href="{listHref}?new" data-testid="channel-new">
				{m.admin_new()}
			</Button>
		{/if}
	{/snippet}
</PageHeader>

<EgressOffNotice enabled={data.egressEnabled} />

<EventsStoppedNotice stopped={data.eventsStopped} />

{#if !data.connected}
	<Notice
		tone="info"
		title={m.admin_channels_unconfigured_title()}
		class="mb-6"
		data-testid="channels-unconfigured"
	>
		{m.admin_channels_unconfigured()}
	</Notice>
{/if}

{#if creating}
	<form method="POST" action="?/create" use:enhance={guardSubmit} class="mb-8 grid max-w-2xl gap-3">
		<Panel title={m.admin_channels_new()}>
			<div class="grid gap-3">
				<ChannelFields
					name={form?.values?.name ?? ''}
					channel={form?.values?.channel ?? ''}
					topics={form?.values?.topics?.split(',') ?? ['requests_waiting']}
					decisions={form?.values?.decisions === 'on'}
					field={form?.field}
				/>
				<div class="flex flex-wrap items-center gap-2">
					<Button variant="primary" data-testid="channel-create">{m.admin_create()}</Button>
					<Button variant="ghost" href={listHref}>{m.admin_cancel()}</Button>
				</div>
			</div>
		</Panel>
	</form>
{/if}

<ul class="divide-y divide-line rounded-xl border border-line bg-panel">
	{#each data.channels as channel (channel.id)}
		<EndpointRow
			endpoint={channel}
			href={localizePath(`/admin/settings/channels/${channel.id}`, data.locale)}
			testId="channel-row"
		>
			{#snippet tag()}
				<Badge data-testid="channel-kind">{channelKindLabel(channel.kind)}</Badge>
			{/snippet}
			<span>{channel.topics.map(notificationTopicLabel).join(' · ')}</span>
		</EndpointRow>
	{:else}
		<li>
			<EmptyState
				data-testid="channels-empty"
				title={m.admin_channels_empty_title()}
				message={m.admin_channels_empty_message()}
			>
				{#if data.connected && !creating}
					<Button variant="secondary" href="{listHref}?new" data-testid="channels-empty-create">
						{m.admin_channels_new()}
					</Button>
				{/if}
			</EmptyState>
		</li>
	{/each}
</ul>
