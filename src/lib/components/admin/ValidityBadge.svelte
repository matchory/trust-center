<script lang="ts">
	import CircleAlert from '@lucide/svelte/icons/circle-alert';
	import Clock from '@lucide/svelte/icons/clock';
	import Badge from '#lib/components/ui/Badge.svelte';
	import type { FileValidity } from '#lib/format.ts';
	import { m } from '#lib/paraglide/messages.js';

	let { validity }: { validity: FileValidity } = $props();

	const VALIDITY = {
		expired: { tone: 'danger', icon: CircleAlert, label: m.documents_status_expired },
		expiring: { tone: 'warn', icon: Clock, label: m.documents_status_expiring },
		'not-yet-valid': { tone: 'neutral', icon: null, label: m.documents_status_not_yet_valid }
	} as const;
</script>

{#if validity !== 'current'}
	{@const pill = VALIDITY[validity]}
	<Badge tone={pill.tone} icon={pill.icon}>{pill.label()}</Badge>
{/if}
