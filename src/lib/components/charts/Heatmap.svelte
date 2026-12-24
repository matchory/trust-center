<script lang="ts">
	import { Axis, Cell, Chart, Layer, Text, Tooltip } from 'layerchart/svg';
	import { formatCount } from '#lib/format.ts';
	import { m } from '#lib/paraglide/messages.js';
	import ChartFrame from './ChartFrame.svelte';

	let {
		grid,
		locale,
		label,
		'data-testid': testId
	}: {
		/** Seven rows from Monday, twenty-four hours each. */
		grid: readonly (readonly number[])[];
		locale: string;
		label: string;
		'data-testid'?: string;
	} = $props();

	// Text, so both axes get a band scale.
	type Slot = { weekday: string; hour: string; count: number };

	const SHARES = [0, 25, 50, 75, 100];
	const STEPS = ['bg-panel-muted', 'bg-accent/25', 'bg-accent/50', 'bg-accent/75', 'bg-accent'];
	const ROW = 22;
	// 2024-01-01 was a Monday.
	const dayName = (weekday: number, form: 'short' | 'long') =>
		new Intl.DateTimeFormat(locale, { weekday: form, timeZone: 'UTC' }).format(
			Date.UTC(2024, 0, 1 + weekday)
		);
	const hourName = (hour: number) => `${String(hour).padStart(2, '0')}:00`;

	let slots = $derived(
		grid.flatMap((row, weekday) =>
			row.map((count, hour): Slot => ({ weekday: String(weekday), hour: hourName(hour), count }))
		)
	);
	let peak = $derived(Math.max(...grid.flat()));
	let busiest = $derived(peak > 0 ? slots.find((slot) => slot.count === peak)! : null);

	const fill = (slot: Slot) => {
		const step = slot.count === 0 ? 0 : Math.ceil((slot.count / peak) * 4);
		return step === 0
			? 'var(--ui-panel-muted)'
			: `color-mix(in oklab, var(--ui-accent) ${SHARES[step]}%, transparent)`;
	};
	const sentence = (slot: Slot) =>
		m.admin_insights_arrivals_cell({
			day: dayName(Number(slot.weekday), 'long'),
			hour: slot.hour,
			count: slot.count
		});
</script>

<div data-testid={testId}>
	<ChartFrame kind="cells" {label} height={7 * ROW + 20}>
		<Chart
			data={slots}
			x="hour"
			y="weekday"
			padding={{ top: 0, right: 32, bottom: 20, left: 36 }}
			tooltipContext={{ mode: 'band' }}
		>
			{#snippet children({ context })}
				<Layer>
					<Axis
						placement="left"
						rule={false}
						tickLength={0}
						format={(weekday: string) => dayName(Number(weekday), 'short')}
						classes={{ tickLabel: 'fill-ink-muted text-xs' }}
					/>
					<Axis
						placement="bottom"
						rule={false}
						tickLength={0}
						ticks={[0, 6, 12, 18].map(hourName)}
						classes={{ tickLabel: 'fill-ink-muted text-xs tabular' }}
					/>
					<Cell x="hour" y="weekday" {fill} rx={3} stroke="var(--ui-panel)" strokeWidth={2} />
					{#each grid as row, weekday (weekday)}
						<Text
							x={context.width + 32}
							y={(context.yScale(String(weekday)) ?? 0) + (context.yScale.bandwidth?.() ?? 0) / 2}
							value={formatCount(
								row.reduce((sum, count) => sum + count, 0),
								locale
							)}
							textAnchor="end"
							verticalAnchor="middle"
							class="fill-ink text-xs tabular"
						/>
					{/each}
				</Layer>
				<Tooltip.Root>
					{#snippet children({ data })}
						<Tooltip.Header>{sentence(data)}</Tooltip.Header>
					{/snippet}
				</Tooltip.Root>
			{/snippet}
		</Chart>
	</ChartFrame>
	<ul class="sr-only">
		{#each slots.filter((slot) => slot.count > 0) as slot (`${slot.weekday}-${slot.hour}`)}
			<li>{sentence(slot)}</li>
		{/each}
	</ul>

	<div class="mt-4 flex flex-wrap items-center justify-between gap-x-6 gap-y-2 text-sm">
		<p class="text-ink-muted" data-testid={testId ? `${testId}-busiest` : undefined}>
			{#if busiest}
				{m.admin_insights_arrivals_busiest()}
				<span class="text-ink">{sentence(busiest)}</span>
			{:else}
				{m.admin_dashboard_empty()}
			{/if}
		</p>
		<p class="flex items-center gap-1 text-xs text-ink-muted" aria-hidden="true">
			{m.admin_insights_scale_fewer()}
			{#each STEPS as tone (tone)}<span class="size-3 rounded-xs {tone}"></span>{/each}
			{m.admin_insights_scale_more()}
		</p>
	</div>
</div>
