<script lang="ts">
	import { CircleCheck, EyeOff, Globe } from '@lucide/svelte';
	import Badge from '#lib/components/ui/Badge.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import type { Component } from 'svelte';
	import type { HTMLAttributes } from 'svelte/elements';

	/**
	 * Publication and translation state, for the content editors (A6, A10).
	 *
	 * `hidden` is published but kept off the portal by something else the
	 * portal's predicate reads — a control whose status is not one the portal
	 * shows. "Published" alone would say a visitor can see it, which is untrue.
	 */
	type ContentState = 'draft' | 'published' | 'hidden' | 'untranslated';

	let { state, ...rest }: { state: ContentState } & HTMLAttributes<HTMLSpanElement> = $props();

	const LABEL: Record<ContentState, () => string> = {
		draft: () => m.admin_content_state_draft(),
		published: () => m.admin_content_state_published(),
		hidden: () => m.admin_content_state_hidden(),
		untranslated: () => m.admin_content_state_untranslated()
	};

	const TONE: Record<ContentState, 'neutral' | 'ok' | 'warn'> = {
		draft: 'neutral',
		published: 'ok',
		hidden: 'warn',
		untranslated: 'warn'
	};

	const GLYPH: Record<ContentState, Component | null> = {
		draft: null,
		published: CircleCheck,
		hidden: EyeOff,
		untranslated: Globe
	};
</script>

<Badge tone={TONE[state]} icon={GLYPH[state]} {...rest}>{LABEL[state]()}</Badge>
