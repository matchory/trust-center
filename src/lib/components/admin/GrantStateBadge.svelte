<script lang="ts">
	import { CircleSlash, Clock, OctagonAlert } from '@lucide/svelte';
	import Badge from '#lib/components/ui/Badge.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import type { Component } from 'svelte';
	import type { HTMLAttributes } from 'svelte/elements';
	import type { GrantDisplayState } from '#lib/nda-types.ts';

	/**
	 * How a grant's state reads, in one place. The grants list, the requester
	 * page and the company page each carried a byte-identical copy of these two
	 * maps: a sixth member of `GRANT_STATES` would have rendered as a raw enum
	 * string in a neutral badge on whichever screen was forgotten, and nothing
	 * would have failed.
	 *
	 * Both maps are exhaustive `Record<GrantDisplayState, …>`, so that omission
	 * is now a compile error rather than a fallback — which is why neither call
	 * site needs the `?? 'neutral'` / `?? state` it used to carry.
	 */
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
		// The octagon, matching `Notice`'s `danger` tone rather than its `warn`
		// one: A4 draws this badge directly above a danger `Notice` saying the
		// same thing, and two shapes for one meaning is what
		// `NOTICE-GLYPH-COLLISION` was about. Tone decides the shape.
		blocked: OctagonAlert,
		undeliverable: Clock,
		ready: Clock
	};

	/**
	 * `true` for `active` only: A10 gives it a dot rather than a glyph, because
	 * a dot reads as "a light is on" rather than as an assertion. A separate map
	 * rather than inferring it from `TONE` — `Badge`'s `dot` prop is explicit for
	 * the same reason.
	 */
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
