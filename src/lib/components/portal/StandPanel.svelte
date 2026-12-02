<script lang="ts">
	import FallbackNotice from '$lib/components/portal/FallbackNotice.svelte';
	import StatusPill from '$lib/components/portal/StatusPill.svelte';
	import { fileValidity, formatDay, type FileValidity } from '$lib/format';
	import { localizePath } from '$lib/i18n/locale';
	import { m } from '$lib/paraglide/messages.js';
	import { PORTAL_SECTIONS } from '$lib/portal/sections';
	import { tierLabel } from '$lib/portal/words';
	import type { PublicCertification } from '$lib/server/content/certifications';
	import type { PublicPostureStatement } from '$lib/server/content/posture';

	let {
		certifications,
		posture,
		statusPageUrl,
		lastUpdated,
		locale
	}: {
		certifications: PublicCertification[];
		/** Section links already narrowed to sections that exist, by the page load. */
		posture: PublicPostureStatement[];
		statusPageUrl: string | null;
		lastUpdated: Date | null;
		locale: string;
	} = $props();

	const id = $props.id();

	const VALIDITY: Record<
		FileValidity,
		{ tone: 'ok' | 'warn' | 'danger' | 'neutral'; label: () => string }
	> = {
		current: { tone: 'ok', label: m.documents_status_current },
		expiring: { tone: 'warn', label: m.documents_status_expiring },
		expired: { tone: 'danger', label: m.documents_status_expired },
		'not-yet-valid': { tone: 'neutral', label: m.documents_status_not_yet_valid }
	};

	type Link = { href: string; text: string; external?: boolean; download?: boolean };

	function postureLink(link: PublicPostureStatement['link']): Link | null {
		if (!link) return null;
		if (link.kind === 'document') {
			return link.tier === 'public' && link.fileId
				? { href: `/api/documents/${link.fileId}`, text: m.documents_download(), download: true }
				: {
						href: `${localizePath('/request', locale)}?document=${link.documentId}`,
						text: m.documents_request_access()
					};
		}
		if (link.kind === 'section') {
			const section = PORTAL_SECTIONS.find((item) => item.key === link.section);
			return section ? { href: localizePath(section.path, locale), text: section.label() } : null;
		}
		return { href: link.url, text: m.portal_home_stand_learn_more(), external: true };
	}

	// Several rows can offer the same link text, so each link's name carries its
	// row's label; the visible words come first in it, as WCAG 2.5.3 asks. A
	// visually hidden span would do the same with a stray space in Chromium's
	// computed name ("Certificate , ISO …"), since it is positioned out of flow.
	//
	// A standalone link on the small step is under 24px tall at its line height;
	// the explicit line box keeps it a full-size target (spec §8).
	const LINK = 'p-link p-small inline-block leading-6';
	const ROW =
		'grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-0.5 border-t border-line px-[22px] py-3.5';
	const SENTENCE = 'col-start-1 p-small text-ink-muted';
	const END = 'col-start-2 row-span-2 row-start-1 flex flex-col items-end gap-1 self-center';
</script>

<!-- The accent rule across the top is a pseudo-element rather than a border:
     `.p-card` swaps its shadow for a 1px border in dark mode and on paper,
     which would replace a border-top along with it. -->
<section
	data-testid="stand-panel"
	aria-labelledby="{id}-title"
	class="p-card overflow-hidden bg-panel before:block before:h-[3px] before:bg-accent"
>
	<h2 id="{id}-title" class="p-group px-[22px] pt-4 pb-3">{m.portal_home_stand_title()}</h2>

	<!-- A description list, so a screen reader hears each label with its
	     statement as a pair; the labels are not headings (spec §8). -->
	<dl data-testid="certifications">
		{#each certifications as item (item.id)}
			{@const validity = VALIDITY[fileValidity(item)]}
			<div data-testid="certification-{item.slug}" class={ROW}>
				<dt class="font-medium">{item.framework}</dt>
				<dd class={SENTENCE}>
					{m.portal_home_stand_audited({ issuer: item.issuer })}
					{#if item.validUntil}
						{m.portal_home_stand_valid_until({ date: formatDay(item.validUntil, locale) })}
					{/if}
				</dd>
				<dd class={END}>
					<StatusPill tone={validity.tone}>{validity.label()}</StatusPill>
					{#if item.certificateFileId}
						<a
							data-testid="certificate-{item.slug}"
							href="/api/documents/{item.certificateFileId}"
							aria-label="{m.certifications_certificate()}, {item.framework}"
							class="{LINK} p-print-href">{m.certifications_certificate()}</a
						>
					{/if}
				</dd>
			</div>
		{/each}

		{#each posture as item (item.id)}
			{@const link = postureLink(item.link)}
			<div data-testid="posture-{item.slug}" class={ROW}>
				<dt class="font-medium">
					{item.label}
					{#if item.isTranslationFallback}<FallbackNotice locale={item.translationLocale} />{/if}
				</dt>
				<dd class={SENTENCE}>{item.statement}</dd>
				{#if item.status !== 'none' || link}
					<dd class={END}>
						{#if item.status === 'current'}
							<StatusPill tone="ok">{m.documents_status_current()}</StatusPill>
						{:else if item.status === 'on_request'}
							<StatusPill tone="warn">{tierLabel('request', 'list')}</StatusPill>
						{/if}
						{#if link}
							<a
								href={link.href}
								rel={link.external ? 'noreferrer noopener external' : undefined}
								aria-label="{link.text}, {item.label}"
								class="{LINK}{link.download ? ' p-print-href' : ''}">{link.text}</a
							>
						{/if}
					</dd>
				{/if}
			</div>
		{/each}

		{#if statusPageUrl}
			<div data-testid="stand-status-page" class={ROW}>
				<dt class="font-medium">{m.portal_footer_status()}</dt>
				<dd class={SENTENCE}>{m.portal_home_stand_status_sentence()}</dd>
				<dd class={END}>
					<a href={statusPageUrl} rel="noreferrer noopener external" class={LINK}
						>{m.portal_home_stand_status_link()}</a
					>
				</dd>
			</div>
		{/if}
	</dl>

	{#if lastUpdated}
		<!-- The date of the latest published change, not of a review: nothing
		     records a review, so the page does not claim one (spec §6.2). -->
		<p
			data-testid="stand-last-updated"
			class="border-t border-line px-[22px] pt-3 pb-4 p-small text-ink-muted"
		>
			{m.portal_home_last_updated()}
			<time datetime={lastUpdated.toISOString()}>{formatDay(lastUpdated, locale)}</time>
		</p>
	{/if}
</section>
