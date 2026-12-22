<script lang="ts">
	import { auditTone, type BadgeTone } from '#lib/admin/audit-tone.ts';
	import type { HTMLAttributes } from 'svelte/elements';

	/** Not translated: an auditor compares this identifier with the export. */
	let { action, ...rest }: { action: string } & HTMLAttributes<HTMLSpanElement> = $props();

	let tone = $derived(auditTone(action));

	const TONE: Record<BadgeTone, string> = {
		neutral: 'text-ink',
		ok: 'text-ok',
		warn: 'text-warn',
		danger: 'text-danger',
		info: 'text-accent'
	};
</script>

<span data-tone={tone} {...rest} class="font-mono {TONE[tone]}">{action}</span>
