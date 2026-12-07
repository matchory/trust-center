<script lang="ts">
	import { CircleCheck, CircleSlash, CircleX, Clock } from '@lucide/svelte';
	import Badge from '#lib/components/ui/Badge.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { decidedByRule, type AccessRequestStatus } from '#lib/access-types.ts';
	import type { Component } from 'svelte';
	import type { HTMLAttributes } from 'svelte/elements';

	/**
	 * A request's reading, derived here rather than at each call site.
	 *
	 * Two derivations, both from columns that already exist:
	 *
	 * - **auto-approved.** `verify.ts`'s rule path sets `decidedAt` but never
	 *   `decidedByStaffId`; a staff decision sets both. So a decided request with
	 *   no staff id is exactly one a rule decided (spec §8.5.4) — no new column,
	 *   and it covers A2's rule-denied row too.
	 * - **aged pending.** A2: a pending request turns amber once it has waited
	 *   more than one working day.
	 *
	 * There is deliberately no `withdrawn`. A2 draws one, but no such status
	 * exists and none is being invented as a badge (spec §8.5.3).
	 */
	let {
		status,
		decidedByStaffId,
		waitingHours = 0,
		...rest
	}: {
		status: AccessRequestStatus;
		decidedByStaffId: string | null;
		waitingHours?: number;
	} & HTMLAttributes<HTMLSpanElement> = $props();

	// The shared predicate, not a local copy: the queue's load asks the same
	// question of the same row to decide which rows get a rule named beneath
	// them, and a badge reading "Auto-approved" with no rule under it is what two
	// spellings of it would eventually produce.
	const byRule = $derived(decidedByRule({ status, decidedByStaffId }));
	const aged = $derived(status === 'pending' && waitingHours > 24);

	const TONE: Record<AccessRequestStatus, 'ok' | 'neutral' | 'danger' | 'warn' | 'info'> = {
		unverified: 'neutral',
		pending: 'neutral',
		info_requested: 'warn',
		approved: 'ok',
		denied: 'danger'
	};

	const GLYPH: Record<AccessRequestStatus, Component | null> = {
		unverified: null,
		// No glyph — `pending` gets a dot instead, via `Badge`'s `dot` prop below.
		pending: null,
		info_requested: Clock,
		approved: CircleCheck,
		denied: CircleX
	};

	const LABEL: Record<AccessRequestStatus, () => string> = {
		unverified: () => m.admin_request_state_unverified(),
		pending: () => m.admin_request_status_pending(),
		info_requested: () => m.admin_request_status_info_requested(),
		approved: () => m.admin_request_status_approved(),
		denied: () => m.admin_request_status_denied()
	};

	// Annotated explicitly: the nested ternary otherwise widens to `string`,
	// which Badge's `tone`/`icon` props (a closed union, `Component | null`)
	// don't accept.
	let tone: 'ok' | 'neutral' | 'danger' | 'warn' | 'info' = $derived(
		byRule && status === 'approved' ? 'info' : aged ? 'warn' : TONE[status]
	);
	let icon: Component | null = $derived(
		aged ? Clock : byRule && status === 'denied' ? CircleSlash : GLYPH[status]
	);
	// `pending` is the other highest-frequency state, alongside `active`: a dot
	// rather than a glyph. `Badge` prefers `icon` over `dot`, so an aged pending
	// request (which sets `icon` to `Clock` above) shows the clock, not the dot.
	let dot = $derived(status === 'pending');
	let label = $derived(
		byRule && status === 'approved'
			? m.admin_request_state_auto_approved()
			: aged
				? m.admin_request_state_pending_aged({ days: Math.floor(waitingHours / 24) })
				: LABEL[status]()
	);
</script>

<Badge {tone} {icon} {dot} {...rest}>{label}</Badge>
