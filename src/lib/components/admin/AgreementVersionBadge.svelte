<script lang="ts">
	import { STANDING_LABEL, type VersionStanding } from '#lib/admin/agreements.ts';
	import Badge from '#lib/components/ui/Badge.svelte';
	import type { HTMLAttributes } from 'svelte/elements';

	let { standing, ...rest }: { standing: VersionStanding } & HTMLAttributes<HTMLSpanElement> =
		$props();
</script>

<Badge tone={standing === 'in-force' ? 'ok' : 'neutral'} {...rest}>
	{STANDING_LABEL[standing]()}
</Badge>
