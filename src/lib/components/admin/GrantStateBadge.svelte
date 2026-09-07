<script lang="ts">
	import Badge from '$lib/components/ui/Badge.svelte';
	import { m } from '$lib/paraglide/messages.js';
	import type { HTMLAttributes } from 'svelte/elements';
	import type { GrantState } from '$lib/nda-types';

	/**
	 * How a grant's state reads, in one place. The grants list, the requester
	 * page and the company page each carried a byte-identical copy of these two
	 * maps: a sixth member of `GRANT_STATES` would have rendered as a raw enum
	 * string in a neutral badge on whichever screen was forgotten, and nothing
	 * would have failed.
	 *
	 * Both maps are exhaustive `Record<GrantState, …>`, so that omission is now a
	 * compile error rather than a fallback — which is why neither call site needs
	 * the `?? 'neutral'` / `?? state` it used to carry.
	 */
	let { state, ...rest }: { state: GrantState } & HTMLAttributes<HTMLSpanElement> = $props();

	const LABEL: Record<GrantState, () => string> = {
		active: () => m.admin_grant_state_active(),
		expired: () => m.admin_grant_state_expired(),
		revoked: () => m.admin_grant_state_revoked(),
		pending_acceptance: () => m.admin_grant_state_pending_acceptance(),
		unaccepted: () => m.admin_grant_state_unaccepted()
	};

	const TONE: Record<GrantState, 'ok' | 'neutral' | 'danger' | 'warn'> = {
		active: 'ok',
		expired: 'neutral',
		revoked: 'danger',
		pending_acceptance: 'warn',
		unaccepted: 'warn'
	};
</script>

<Badge tone={TONE[state]} {...rest}>{LABEL[state]()}</Badge>
