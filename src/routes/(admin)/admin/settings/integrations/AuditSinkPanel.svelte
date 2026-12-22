<script lang="ts">
	import { enhance } from '$app/forms';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import AuditActionName from '#lib/components/admin/AuditActionName.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import DescriptionList from '#lib/components/ui/DescriptionList.svelte';
	import { sinkLastError } from '#lib/admin/failure-reasons.ts';
	import { auditSinkLabel } from '#lib/admin/words.ts';
	import { formatDateTime } from '#lib/format.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageData } from './$types';

	type Status = PageData['auditSink'];
	type Sink = Status['sinks'][number];
	type Lock = NonNullable<Sink['objectLock']>;

	let {
		status,
		locale,
		gapCheck
	}: {
		status: Status;
		locale: string;
		gapCheck: { count: number; events: { seq: string; at: Date; action: string }[] } | null;
	} = $props();

	const when = (at: Date) => formatDateTime(at, locale);

	const LOCK_LABEL: Record<Lock, () => string> = {
		compliance: () => m.admin_auditsink_lock_compliance(),
		governance: () => m.admin_auditsink_lock_governance(),
		none: () => m.admin_auditsink_lock_none(),
		unknown: () => m.admin_auditsink_lock_unknown()
	};

	const LOCK_TONE: Record<Lock, string> = {
		compliance: 'text-ok',
		governance: 'text-ok',
		none: 'text-danger',
		unknown: 'text-warn'
	};

	function tailLine(): string {
		const tail = status.coverage.unshippedTail;

		if (tail === null) return m.admin_auditsink_coverage_unshipped_unknown();
		if (tail === 0) return m.admin_auditsink_coverage_shipped_all();

		return m.admin_auditsink_coverage_unshipped({ count: tail });
	}

	function errorLine(sink: Sink): string {
		if (!sink.lastError) return m.admin_auditsink_no_error();

		return sinkLastError(sink.lastError.reason, sink.lastError.statusCode);
	}
</script>

<section class="mt-10" data-testid="auditsink-panel">
	<Panel title={m.admin_auditsink()} description={m.admin_auditsink_intro()}>
		<div class="grid gap-4">
			{#if !status.enabled}
				<p
					data-testid="auditsink-off"
					class="rounded-md border border-warn bg-warn-surface p-3 text-sm text-warn"
				>
					{m.admin_auditsink_off()}
				</p>
			{/if}

			{#if status.enabled || status.coverage.lastBatchAt}
				<DescriptionList>
					<dt>{m.admin_auditsink_coverage()}</dt>
					<dd class="grid gap-0.5 tabular" data-testid="auditsink-coverage">
						<span class="text-ink-muted" data-testid="auditsink-tail">{tailLine()}</span>
						{#if status.coverage.lastBatchAt}
							<span class="text-ink-muted">
								{m.admin_auditsink_last_batch({ at: when(status.coverage.lastBatchAt) })}
							</span>
						{/if}
						<span class="text-ink-muted" data-testid="auditsink-attested">
							{status.coverage.lastAttestedAt
								? m.admin_auditsink_last_attested({ at: when(status.coverage.lastAttestedAt) })
								: m.admin_auditsink_never_attested()}
						</span>
					</dd>
				</DescriptionList>
			{/if}

			<ul class="divide-y divide-line rounded-lg border border-line bg-panel">
				{#each status.sinks as sink (sink.name)}
					<li class="grid gap-1 p-4" data-testid="auditsink-row-{sink.name}">
						<div class="flex flex-wrap items-center gap-3">
							<span class="font-medium">{auditSinkLabel(sink.name)}</span>
							{#if !sink.configured}
								<span data-testid="auditsink-unconfigured" class="text-sm text-ink-muted">
									{m.admin_auditsink_not_configured()}
								</span>
							{:else if sink.objectLock}
								<span
									data-testid="auditsink-lock-{sink.name}"
									class="text-sm {LOCK_TONE[sink.objectLock]}"
								>
									{m.admin_auditsink_lock()}: {LOCK_LABEL[sink.objectLock]()}
								</span>
							{/if}
						</div>

						{#if sink.configured}
							<div class="flex flex-wrap gap-4 text-sm text-ink-muted">
								<span data-testid="auditsink-pending-{sink.name}">
									{m.admin_auditsink_pending({ count: sink.pending })}
								</span>
								{#if sink.oldestPendingAt}
									<span>{m.admin_auditsink_oldest({ at: when(sink.oldestPendingAt) })}</span>
								{/if}
								{#if sink.shippedThroughAt}
									<span data-testid="auditsink-through-{sink.name}">
										{m.admin_auditsink_shipped_through({ at: when(sink.shippedThroughAt) })}
									</span>
								{/if}
								<span>
									{sink.lastShippedAt
										? m.admin_auditsink_last_shipped({ at: when(sink.lastShippedAt) })
										: m.admin_auditsink_never_shipped()}
								</span>
								<span class={sink.lastError ? 'text-danger' : ''}>{errorLine(sink)}</span>
							</div>

							{#if sink.digestMismatches > 0}
								<p data-testid="auditsink-mismatch-{sink.name}" class="text-sm text-ink-muted">
									<span class="tabular">
										{m.admin_auditsink_mismatches({ count: sink.digestMismatches })}
									</span>
									—
									{m.admin_auditsink_mismatch_hint()}
								</p>
							{/if}
						{/if}
					</li>
				{/each}
			</ul>

			<div class="grid gap-2" data-testid="auditsink-gaps">
				<p class="text-sm text-ink-muted">
					{m.admin_auditsink_gaps_hint()}
					{#if !status.enabled}
						<span data-testid="auditsink-gaps-off">{m.admin_auditsink_gaps_off()}</span>
					{/if}
				</p>
				<form method="POST" action="?/checkGaps" use:enhance={guardSubmit}>
					<Button size="sm" data-testid="auditsink-gaps-check">
						{m.admin_auditsink_gaps_check()}
					</Button>
				</form>

				{#if gapCheck && gapCheck.count === 0}
					<p data-testid="auditsink-gaps-none" class="text-sm text-ok">
						{m.admin_auditsink_gaps_none()}
					</p>
				{:else if gapCheck}
					<div data-testid="auditsink-gaps-found" class="grid gap-1 text-sm">
						<p class="text-danger">{m.admin_auditsink_gaps_found({ count: gapCheck.count })}</p>
						<ul class="grid gap-0.5">
							{#each gapCheck.events as event (event.seq)}
								<li>
									<span class="text-ink-muted tabular">{when(event.at)}</span>,
									<AuditActionName action={event.action} />
								</li>
							{/each}
						</ul>
						{#if gapCheck.count > gapCheck.events.length}
							<p class="text-ink-muted">
								{m.admin_auditsink_gaps_more({ count: gapCheck.count - gapCheck.events.length })}
							</p>
						{/if}
					</div>
				{/if}
			</div>
		</div>
	</Panel>
</section>
