<script lang="ts">
	import EmptyState from '$lib/components/ui/EmptyState.svelte';
	import PageHeader from '$lib/components/ui/PageHeader.svelte';
	import Panel from '$lib/components/ui/Panel.svelte';
	import StatCard from '$lib/components/ui/StatCard.svelte';
	import { formatDate } from '$lib/format';
	import { localizePath } from '$lib/i18n/locale';
	import { m } from '$lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	// The tone is the tile's *severity*, not its subject (see `StatCard`): A1
	// fills the tile carrying work and tints the two that report a problem. A
	// tinted tile reporting zero is an alarm about nothing, so both fall back
	// to neutral when their count is nil.
	let expiringTone = $derived(
		data.tiles.expiring.count > 0 ? ('warn' as const) : ('neutral' as const)
	);
	let blockedTone = $derived(
		data.tiles.blocked.count > 0 ? ('danger' as const) : ('neutral' as const)
	);

	// Signed, because "+3" and "-3" are different news and a bare 3 is neither.
	// Through `Intl` rather than a hand-written '+', so a German console reads
	// right.
	let net = $derived(
		new Intl.NumberFormat(data.locale, { signDisplay: 'exceptZero' }).format(
			data.tiles.activeGrants.net30
		)
	);

	// The panel shows two and collapses the rest (spec §8.2). The ranking is the
	// registry's, not this page's — it sorted before returning, so the two
	// cannot disagree about what "top" means.
	let shown = $derived(data.attention.slice(0, 2));
	let hidden = $derived(data.attention.length - shown.length);
</script>

<PageHeader title={m.admin_overview()} description={m.admin_overview_intro()} />

<div class="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
	<StatCard
		data-testid="overview-tile-waiting"
		tone="accent"
		label={m.admin_overview_waiting()}
		value={data.tiles.waiting.count}
		detail={data.tiles.waiting.oldestAt
			? m.admin_overview_waiting_oldest({
					date: formatDate(data.tiles.waiting.oldestAt, data.locale)
				})
			: null}
		href={localizePath('/admin/requests', data.locale)}
	/>
	<StatCard
		data-testid="overview-tile-grants"
		label={m.admin_overview_grants()}
		value={data.tiles.activeGrants.count}
		detail={m.admin_overview_grants_net({ net })}
		href={localizePath('/admin/grants', data.locale)}
	/>
	<StatCard
		data-testid="overview-tile-expiring"
		tone={expiringTone}
		label={m.admin_overview_expiring()}
		value={data.tiles.expiring.count}
		detail={data.tiles.expiring.nearest.length > 0
			? data.tiles.expiring.nearest.map((row) => row.name).join(', ')
			: null}
		href={localizePath('/admin/grants', data.locale)}
	/>
	<StatCard
		data-testid="overview-tile-blocked"
		tone={blockedTone}
		label={m.admin_overview_blocked()}
		value={data.tiles.blocked.count}
		detail={data.tiles.blocked.count > 0 ? m.admin_overview_blocked_detail() : null}
		href={localizePath('/admin/grants', data.locale)}
	/>
</div>

<div class="mt-6 grid gap-4 lg:grid-cols-2">
	<!-- The test id lives on a wrapper: `Panel` takes named props only and
	     spreads no rest attributes, so one written on the component would be
	     dropped silently. -->
	<div data-testid="overview-attention">
		<Panel title={m.admin_overview_attention()}>
			{#if data.attention.length === 0}
				<!-- A1's own line, and it is a sentence rather than a zero: "nothing
				     here means nothing is blocked" is what an operator needs told. -->
				<EmptyState
					data-testid="overview-attention-empty"
					message={m.admin_overview_attention_empty()}
				/>
			{:else}
				<ul class="flex flex-col gap-3">
					{#each shown as item, index (`${item.kind}-${index}`)}
						<li>
							<a
								href={localizePath(item.href, data.locale)}
								class="text-sm underline underline-offset-4
									{item.severity === 'danger' ? 'text-danger' : 'text-warn'}"
							>
								<!-- Translated here, by `kind`, because the registry returns a
								     key and its parameters rather than a rendered string: a
								     server module calling m.*() renders in the base locale, so
								     a German console would read English (spec §8.2). -->
								{#if item.kind === 'blocked-grant'}
									{m.admin_overview_item_blocked({
										name: item.names[data.locale] ?? item.slug
									})}
								{:else if item.kind === 'audit-sink-backlog'}
									{m.admin_overview_item_sink({
										date: formatDate(item.oldestAt, data.locale)
									})}
								{:else}
									{m.admin_overview_item_expiring({
										name: item.name,
										date: formatDate(item.expiresAt, data.locale)
									})}
								{/if}
							</a>
						</li>
					{/each}
				</ul>

				{#if hidden > 0}
					<p data-testid="overview-attention-more" class="mt-3 text-sm text-ink-muted">
						{m.admin_overview_attention_more({ count: hidden })}
					</p>
				{/if}
			{/if}
		</Panel>
	</div>

	<div data-testid="overview-portal">
		<Panel title={m.admin_overview_portal()}>
			<dl class="flex flex-col gap-2 text-sm">
				<div class="flex justify-between gap-4">
					<dt class="text-ink-muted">{m.admin_overview_published()}</dt>
					<dd>
						{data.portal.lastPublishedAt
							? formatDate(data.portal.lastPublishedAt, data.locale)
							: '—'}
					</dd>
				</div>
				<div class="flex justify-between gap-4">
					<dt class="text-ink-muted">{m.admin_overview_delivery()}</dt>
					<dd class={data.portal.sinkBehindSince ? 'text-danger' : ''}>
						{data.portal.sinkBehindSince
							? m.admin_overview_delivery_behind({
									date: formatDate(data.portal.sinkBehindSince, data.locale)
								})
							: m.admin_overview_delivery_current()}
					</dd>
				</div>
				<div class="flex justify-between gap-4">
					<dt class="text-ink-muted">{m.admin_overview_untranslated()}</dt>
					<dd>{data.portal.untranslated}</dd>
				</div>
			</dl>
		</Panel>
	</div>
</div>
