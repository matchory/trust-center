<script lang="ts">
	import type { VersionStanding } from '#lib/admin/agreements.ts';
	import Badge from '#lib/components/ui/Badge.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import type { HTMLAttributes } from 'svelte/elements';

	/** Where an agreement version stands: the agreement editor's list and the version's own page. */
	let { standing, ...rest }: { standing: VersionStanding } & HTMLAttributes<HTMLSpanElement> =
		$props();

	const LABEL: Record<VersionStanding, () => string> = {
		draft: () => m.admin_agreement_draft(),
		'in-force': () => m.admin_agreement_in_force(),
		superseded: () => m.admin_agreement_not_in_force(),
		retired: () => m.admin_agreement_retired()
	};

	const TONE = {
		draft: 'neutral',
		'in-force': 'ok',
		superseded: 'neutral',
		retired: 'neutral'
	} as const;
</script>

<Badge tone={TONE[standing]} {...rest}>{LABEL[standing]()}</Badge>
