<script lang="ts">
	import CircleSlash from '@lucide/svelte/icons/circle-slash';
	import Clock from '@lucide/svelte/icons/clock';
	import OctagonAlert from '@lucide/svelte/icons/octagon-alert';
	import Badge from '#lib/components/ui/Badge.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import type { Component } from 'svelte';
	import type { HTMLAttributes } from 'svelte/elements';
	import type { GrantDisplayState } from '#lib/nda-types.ts';

	let { state, ...rest }: { state: GrantDisplayState } & HTMLAttributes<HTMLSpanElement> = $props();

	const LABEL: Record<GrantDisplayState, () => string> = {
		active: () => m.admin_grant_state_active(),
		expired: () => m.admin_grant_state_expired(),
		revoked: () => m.admin_grant_state_revoked(),
		pending_acceptance: () => m.admin_grant_state_pending_acceptance(),
		unaccepted: () => m.admin_grant_state_unaccepted(),
		blocked: () => m.admin_grant_state_blocked(),
		undeliverable: () => m.admin_grant_state_undeliverable(),
		ready: () => m.admin_grant_state_ready()
	};

	const TONE: Record<GrantDisplayState, 'ok' | 'neutral' | 'danger' | 'warn'> = {
		active: 'ok',
		expired: 'neutral',
		revoked: 'danger',
		pending_acceptance: 'warn',
		unaccepted: 'warn',
		blocked: 'danger',
		undeliverable: 'warn',
		ready: 'neutral'
	};

	const GLYPH: Record<GrantDisplayState, Component | null> = {
		active: null,
		expired: null,
		revoked: CircleSlash,
		pending_acceptance: Clock,
		unaccepted: Clock,
		blocked: OctagonAlert,
		undeliverable: Clock,
		ready: Clock
	};

	const DOT: Record<GrantDisplayState, boolean> = {
		active: true,
		expired: false,
		revoked: false,
		pending_acceptance: false,
		unaccepted: false,
		blocked: false,
		undeliverable: false,
		ready: false
	};
</script>

<Badge tone={TONE[state]} icon={GLYPH[state]} dot={DOT[state]} {...rest}>{LABEL[state]()}</Badge>
