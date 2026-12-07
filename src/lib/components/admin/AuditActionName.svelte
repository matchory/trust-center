<script lang="ts">
	import { auditTone, type BadgeTone } from '#lib/admin/audit-tone.ts';
	import type { HTMLAttributes } from 'svelte/elements';

	/**
	 * An action name in its tone, as **bare coloured monospace** — which is what
	 * A5 draws, and phase 6 corrected: this was a filled `Badge` until the figure
	 * was readable. §9.4 specifies the tone *map*, never the chrome.
	 *
	 * Both surfaces that render an action name use it — the ledger and the document
	 * editor's History rail — and A5 and A6 draw the same thing in each: a coloured
	 * name on the row's own ground, never a filled pill.
	 *
	 * The glyphs went with the chrome, and the rule they came from survives.
	 * A10 gives every non-neutral badge a glyph because a badge's whole content
	 * is a state word whose meaning is carried by colour; here the content is
	 * `grant.revoked`, which says what happened with no colour at all. The tone
	 * is a scanning aid over a ledger, not the reading.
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

	// `neutral` is the bulk of the ledger and takes plain ink rather than the
	// muted step: the action is the row's identifier, not an aside.
	const TONE: Record<BadgeTone, string> = {
		neutral: 'text-ink',
		ok: 'text-ok',
		warn: 'text-warn',
		danger: 'text-danger',
		info: 'text-accent'
	};
</script>

<!-- `data-tone` outlives the badge it came from: §11 reads the tone off the
     attribute rather than off a class name, so the assertion stays a test of
     the tone map instead of a test of Tailwind. -->
<span data-tone={tone} {...rest} class="font-mono {TONE[tone]}">{action}</span>
