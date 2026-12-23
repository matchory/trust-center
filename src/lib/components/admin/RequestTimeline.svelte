<script lang="ts">
	import Check from '@lucide/svelte/icons/check';
	import Clock from '@lucide/svelte/icons/clock';
	import Inbox from '@lucide/svelte/icons/inbox';
	import MailCheck from '@lucide/svelte/icons/mail-check';
	import MessageCircleQuestion from '@lucide/svelte/icons/message-circle-question';
	import UserSearch from '@lucide/svelte/icons/user-search';
	import X from '@lucide/svelte/icons/x';
	import { elapsedParts, formatMinute } from '#lib/format.ts';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { TimelineEntry, TimelineStep } from '#lib/server/access/timeline.ts';
	import type { Component } from 'svelte';

	let {
		entries,
		locale,
		open,
		since,
		reason = null
	}: {
		entries: readonly TimelineEntry[];
		locale: string;
		/** Still to be decided: the line ends in a step that has not happened. */
		open: boolean;
		since: Date;
		reason?: string | null;
	} = $props();

	const GLYPH: Record<TimelineStep, Component> = {
		submitted: Inbox,
		verified: MailCheck,
		held: UserSearch,
		approved: Check,
		denied: X,
		asked: MessageCircleQuestion,
		closed: X
	};

	const TONE: Record<TimelineStep, string> = {
		submitted: 'bg-panel-muted text-ink-muted',
		verified: 'bg-panel-muted text-ink-muted',
		held: 'bg-panel-muted text-ink-muted',
		approved: 'bg-ok-surface text-ok',
		denied: 'bg-danger-surface text-danger',
		asked: 'bg-warn-surface text-warn',
		closed: 'bg-panel-muted text-ink-muted'
	};

	function title(entry: TimelineEntry): string {
		const name = entry.staff ?? m.admin_timeline_someone();
		switch (entry.step) {
			case 'submitted':
				return m.admin_timeline_submitted();
			case 'verified':
				return m.admin_timeline_verified();
			case 'held':
				return m.admin_timeline_held();
			case 'approved':
				return entry.rule ? m.admin_timeline_auto_approved() : m.admin_timeline_approved({ name });
			case 'denied':
				return entry.rule ? m.admin_timeline_auto_denied() : m.admin_timeline_denied({ name });
			case 'asked':
				return m.admin_timeline_asked({ name });
			case 'closed':
				return m.admin_timeline_closed({ name });
		}
	}

	function detail(entry: TimelineEntry): string | null {
		if (entry.rule) {
			const pattern = entry.rule.pattern;
			if (pattern === null) return m.admin_timeline_rule_deleted();
			if (entry.blockedBy === 'tier') return m.admin_timeline_rule_blocked_tier({ pattern });
			if (entry.blockedBy === 'requirement') {
				return m.admin_timeline_rule_blocked_requirement({ pattern });
			}
			return m.admin_timeline_rule_applied({ pattern });
		}
		if (entry.step === 'held') return m.admin_timeline_no_rule();
		if (entry.step === 'approved' && entry.termDays) {
			return m.admin_timeline_term({ count: entry.termDays });
		}
		if (entry.step === 'denied') return reason;
		return null;
	}

	let waiting = $derived.by(() => {
		const { days, hours, minutes } = elapsedParts(since);
		return days > 0
			? m.admin_request_waiting_for({ days, hours })
			: hours > 0
				? m.admin_request_waiting_for_hours({ hours })
				: minutes > 0
					? m.admin_request_waiting_for_minutes({ minutes })
					: m.admin_request_waiting_for_moment();
	});

	let lastAsked = $derived(entries.findLast((entry) => entry.step === 'asked')?.key);
</script>

<ol data-testid="request-timeline" class="grid">
	{#each entries as entry, index (entry.key)}
		{@const Glyph = GLYPH[entry.step]}
		{@const note = detail(entry)}
		<li
			data-testid={entry.key === lastAsked ? 'request-detail-question-asked' : undefined}
			data-step={entry.step}
			class="grid grid-cols-[1.75rem_minmax(0,1fr)] gap-x-3"
		>
			<span class="grid grid-rows-[auto_1fr] justify-items-center" aria-hidden="true">
				<span class="grid size-7 place-items-center rounded-full {TONE[entry.step]}">
					<Glyph size={14} />
				</span>
				{#if open || index < entries.length - 1}
					<span class="w-px bg-line"></span>
				{/if}
			</span>
			<div class="grid gap-0.5 pt-0.5 pb-5 text-base in-[li:last-child]:pb-0">
				<span class="font-medium wrap-anywhere text-ink">{title(entry)}</span>
				{#if note}
					<span class="text-sm wrap-anywhere whitespace-pre-line text-ink-muted">{note}</span>
				{/if}
				{#if entry.grantId}
					<a
						href={localizePath(`/admin/grants/${entry.grantId}`, locale)}
						data-testid="request-timeline-grant"
						class="justify-self-start text-sm text-accent underline underline-offset-4"
					>
						{m.admin_timeline_grant()}
					</a>
				{/if}
				<time datetime={entry.at.toISOString()} class="tabular text-sm text-ink-muted">
					{formatMinute(entry.at, locale)}
				</time>
			</div>
		</li>
	{/each}

	{#if open}
		<li data-step="waiting" class="grid grid-cols-[1.75rem_minmax(0,1fr)] gap-x-3">
			<span
				class="grid size-7 place-items-center rounded-full border border-dashed border-line-strong text-ink-muted"
				aria-hidden="true"
			>
				<Clock size={14} />
			</span>
			<div class="grid gap-0.5 pt-0.5 text-base">
				<span class="font-medium text-ink">{m.admin_timeline_waiting()}</span>
				<span class="text-sm text-ink-muted">{waiting}</span>
			</div>
		</li>
	{/if}
</ol>
