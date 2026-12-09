<script lang="ts">
	import FallbackNotice from '#lib/components/portal/FallbackNotice.svelte';
	import Seo from '#lib/components/portal/Seo.svelte';
	import StatusPill from '#lib/components/portal/StatusPill.svelte';
	import {
		PAGE_HEADER,
		PAGE_LEAD,
		TIMELINE_ITEM,
		TIMELINE_LIST
	} from '#lib/components/portal/styles.ts';
	import { formatDay } from '#lib/format.ts';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { updateKindLabel } from '#lib/portal/words.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<Seo
	baseUrl={data.baseUrl}
	title={m.portal_nav_updates()}
	description={m.portal_updates_lead()}
	siteName={data.branding.organizationName}
	locale={data.locale}
	locales={data.locales}
	defaultLocale={data.defaultLocale}
/>

<header class={PAGE_HEADER}>
	<h1 class="p-title">{m.portal_nav_updates()}</h1>
	<p class={PAGE_LEAD} data-testid="updates-lead">
		{m.portal_updates_lead()}
	</p>
	{#if !data.mailOff}
		<p class="p-noprint mt-3">
			<a href={localizePath('/subscribe', data.locale)} class="p-link">
				{m.portal_updates_subscribe_link()}
			</a>
		</p>
	{/if}
</header>

{#if data.posts.length === 0}
	<p data-testid="updates-empty" class="text-ink-muted">{m.portal_updates_empty()}</p>
{:else}
	<!-- The home page's timeline, from the same two class strings. role="list"
	     because preflight removes the list style and Safari then drops the
	     semantics that carry the order. -->
	<ol role="list" class="mb-12 {TIMELINE_LIST}">
		{#each data.posts as post (post.id)}
			<li class="{TIMELINE_ITEM} pb-10 last:pb-0">
				<article data-testid="update-{post.slug}" id="update-{post.slug}">
					<div class="flex flex-wrap items-center gap-x-3 gap-y-1">
						<time datetime={post.publishedAt.toISOString()} class="p-small text-ink-muted">
							{formatDay(post.publishedAt, data.locale)}
						</time>
						<StatusPill tone="neutral">{updateKindLabel(post.kind)}</StatusPill>
						{#if post.isTranslationFallback}
							<FallbackNotice locale={post.translationLocale} />
						{/if}
					</div>

					<h2 class="mt-2 p-group">{post.title}</h2>
					<!-- Plain text, for the same reason as the Questions page. -->
					<p class="mt-1 max-w-[62ch] whitespace-pre-line">{post.body}</p>
				</article>
			</li>
		{/each}
	</ol>
{/if}
