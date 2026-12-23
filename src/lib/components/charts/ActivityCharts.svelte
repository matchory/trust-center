<script lang="ts">
	import { formatCount } from '#lib/format.ts';
	import type { BucketCount, BucketUnit } from '#lib/time-buckets.ts';
	import { m } from '#lib/paraglide/messages.js';
	import TimeColumns from './TimeColumns.svelte';

	let {
		activity,
		locale
	}: {
		activity: {
			unit: BucketUnit;
			requests: readonly BucketCount[];
			downloads: readonly BucketCount[];
		};
		locale: string;
	} = $props();

	const total = (buckets: readonly BucketCount[]) =>
		formatCount(
			buckets.reduce((sum, bucket) => sum + bucket.count, 0),
			locale
		);

	let series = $derived([
		{ key: 'requests', label: m.admin_activity_requests(), buckets: activity.requests },
		{ key: 'downloads', label: m.admin_activity_downloads(), buckets: activity.downloads }
	]);
</script>

<div class="grid gap-6 md:grid-cols-2 [&>*]:min-w-0">
	{#each series as entry (entry.key)}
		<div>
			<p class="flex items-baseline gap-2 text-sm text-ink-muted">
				{entry.label}
				<span class="text-lg text-ink tabular" data-testid="activity-total-{entry.key}">
					{total(entry.buckets)}
				</span>
			</p>
			<TimeColumns
				buckets={entry.buckets}
				unit={activity.unit}
				{locale}
				label={entry.label}
				valueLabel={entry.label}
				data-testid="activity-{entry.key}"
			/>
		</div>
	{/each}
</div>
