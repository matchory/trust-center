<script lang="ts">
	import { CircleCheck, Info, OctagonAlert } from '@lucide/svelte';
	import Badge from '$lib/components/ui/Badge.svelte';
	import { auditTone, type BadgeTone } from '$lib/admin/audit-tone';
	import type { Component } from 'svelte';
	import type { HTMLAttributes } from 'svelte/elements';

	/**
	 * An action name in its tone — the fourth of the console's state badges,
	 * following `GrantStateBadge`'s shape for the same reason it exists: the
	 * mapping lives in one place, so a screen cannot render a tone the others
	 * disagree with.
	 *
	 * The action name itself is **not translated**. It is a permanent
	 * identifier — `translationAction()` owns its spelling and the log can never
	 * be rewritten — so translating it would invent a vocabulary the audit log
	 * does not have, and an auditor comparing a screen against an exported CSV
	 * would be reading two different strings. `/admin/requesters/[id]` and
	 * phase 4's request-history rail render them raw for the same reason.
	 */
	let { action, ...rest }: { action: string } & HTMLAttributes<HTMLSpanElement> = $props();

	let tone = $derived(auditTone(action));

	/**
	 * Tone decides the shape (the rule `NOTICE-GLYPH-COLLISION` was narrowed to
	 * in phase 4), so the ledger separates in monochrome and under deuteranopia
	 * as well as in colour — which `Badge`'s own comment requires of any two
	 * tones that could converge.
	 *
	 * `neutral` gets nothing: it is the bulk of the table, and a glyph on every
	 * row is the same as a glyph on none.
	 */
	const GLYPH: Record<BadgeTone, Component | null> = {
		neutral: null,
		ok: CircleCheck,
		warn: null,
		danger: OctagonAlert,
		info: Info
	};
</script>

<Badge {tone} icon={GLYPH[tone]} {...rest}>{action}</Badge>
