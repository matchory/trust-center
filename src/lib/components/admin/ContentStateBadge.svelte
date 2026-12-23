<script lang="ts">
	import Archive from '@lucide/svelte/icons/archive';
	import CalendarClock from '@lucide/svelte/icons/calendar-clock';
	import CircleCheck from '@lucide/svelte/icons/circle-check';
	import EyeOff from '@lucide/svelte/icons/eye-off';
	import Globe from '@lucide/svelte/icons/globe';
	import Lock from '@lucide/svelte/icons/lock';
	import Badge from '#lib/components/ui/Badge.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import type { Component } from 'svelte';
	import type { HTMLAttributes } from 'svelte/elements';

	type ContentState =
		| 'draft'
		| 'published'
		| 'hidden'
		| 'untranslated'
		| 'announced'
		| 'scheduled'
		| 'restricted'
		| 'archived';

	let {
		state,
		date = '',
		label = null,
		...rest
	}: {
		state: ContentState;
		date?: string;
		label?: string | null;
	} & HTMLAttributes<HTMLSpanElement> = $props();

	const LABEL: Record<ContentState, () => string> = {
		draft: () => m.admin_content_state_draft(),
		published: () => m.admin_content_state_published(),
		announced: () => m.admin_content_state_announced({ date }),
		scheduled: () => m.admin_content_state_scheduled({ date }),
		hidden: () => m.admin_content_state_hidden(),
		restricted: () => m.admin_content_state_restricted(),
		untranslated: () => m.admin_content_state_untranslated(),
		archived: () => m.admin_document_status_archived()
	};

	const TONE: Record<ContentState, 'neutral' | 'ok' | 'warn' | 'info'> = {
		draft: 'neutral',
		published: 'ok',
		announced: 'info',
		scheduled: 'info',
		hidden: 'warn',
		restricted: 'info',
		untranslated: 'warn',
		archived: 'neutral'
	};

	const GLYPH: Record<ContentState, Component | null> = {
		draft: null,
		published: CircleCheck,
		announced: CalendarClock,
		scheduled: CalendarClock,
		hidden: EyeOff,
		restricted: Lock,
		untranslated: Globe,
		archived: Archive
	};
</script>

<Badge tone={TONE[state]} icon={GLYPH[state]} {...rest}>{label ?? LABEL[state]()}</Badge>
