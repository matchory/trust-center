<script lang="ts">
	import { Archive, CalendarClock, CircleCheck, EyeOff, Globe, Lock } from '@lucide/svelte';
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
	 *
	 * `announced` is a subprocessor published ahead of its start: listed on the
	 * portal under the day it starts, which `date` names, already formatted.
	 * Worded as the day it starts, not as "announced" nor "on the portal from":
	 * it is listed already, and whether it was announced is the announcement
	 * badge's to say, so the two must never contradict each other.
	 *
	 * `scheduled` is an update whose date is still ahead: it appears by itself
	 * on that day, which `date` names, already formatted.
	 *
	 * `restricted` is an FAQ answer published on a gated tier: the portal's FAQ
	 * page lists public answers only, so it is on no public page, by design
	 * rather than by a fault, and is not worded or coloured as one.
	 *
	 * `archived` is a document taken down: off the portal, kept with its files,
	 * and worded as the document editor's take-down button names it.
	 */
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
		/**
		 * The words where the type has its own for the state: an agreement is
		 * not "published, not shown" but has no version in force. The state still
		 * picks the tone and the glyph, so the chip reads like its siblings.
		 */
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
