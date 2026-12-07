<script lang="ts">
	import { CircleCheck, Globe } from '@lucide/svelte';
	import Badge from '#lib/components/ui/Badge.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import type { Component } from 'svelte';
	import type { HTMLAttributes } from 'svelte/elements';

	/** Publication and translation state, for the content editors (A6, A10). */
	type ContentState = 'draft' | 'published' | 'untranslated';

	let { state, ...rest }: { state: ContentState } & HTMLAttributes<HTMLSpanElement> = $props();

	const LABEL: Record<ContentState, () => string> = {
		draft: () => m.admin_content_state_draft(),
		published: () => m.admin_content_state_published(),
		untranslated: () => m.admin_content_state_untranslated()
	};

	const TONE: Record<ContentState, 'neutral' | 'ok' | 'warn'> = {
		draft: 'neutral',
		published: 'ok',
		untranslated: 'warn'
	};

	const GLYPH: Record<ContentState, Component | null> = {
		draft: null,
		published: CircleCheck,
		untranslated: Globe
	};
</script>

<Badge tone={TONE[state]} icon={GLYPH[state]} {...rest}>{LABEL[state]()}</Badge>
