<script lang="ts">
	import CircleCheck from '@lucide/svelte/icons/circle-check';
	import CircleSlash from '@lucide/svelte/icons/circle-slash';
	import CircleX from '@lucide/svelte/icons/circle-x';
	import Clock from '@lucide/svelte/icons/clock';
	import Badge from '#lib/components/ui/Badge.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { decidedByRule, type AccessRequestStatus } from '#lib/access-types.ts';
	import type { Component } from 'svelte';
	import type { HTMLAttributes } from 'svelte/elements';

	let {
		status,
		decidedByStaffId,
		closedByErasure = false,
		waitingSince = null,
		...rest
	}: {
		status: AccessRequestStatus;
		decidedByStaffId: string | null;
		closedByErasure?: boolean;
		waitingSince?: Date | null;
	} & HTMLAttributes<HTMLSpanElement> = $props();

	const byRule = $derived(decidedByRule({ status, decidedByStaffId }));
	const waitingHours = $derived(
		waitingSince ? (Date.now() - waitingSince.getTime()) / 3_600_000 : 0
	);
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

	// Annotated: the ternary widens to `string`, which `Badge` refuses.
	let tone: 'ok' | 'neutral' | 'danger' | 'warn' | 'info' = $derived(
		closedByErasure
			? 'neutral'
			: byRule && status === 'approved'
				? 'info'
				: aged
					? 'warn'
					: TONE[status]
	);
	let icon: Component | null = $derived(
		aged ? Clock : closedByErasure || (byRule && status === 'denied') ? CircleSlash : GLYPH[status]
	);
	let dot = $derived(status === 'pending');
	let label = $derived(
		closedByErasure
			? m.admin_request_state_closed()
			: byRule && status === 'approved'
				? m.admin_request_state_auto_approved()
				: aged
					? m.admin_request_state_pending_aged({ days: Math.floor(waitingHours / 24) })
					: LABEL[status]()
	);
</script>

<Badge {tone} {icon} {dot} {...rest}>{label}</Badge>
