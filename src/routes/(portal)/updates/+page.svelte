<script lang="ts">
	import FallbackNotice from '$lib/components/portal/FallbackNotice.svelte';
	import Seo from '$lib/components/portal/Seo.svelte';
	import Badge from '$lib/components/ui/Badge.svelte';
	import EmptyState from '$lib/components/ui/EmptyState.svelte';
	import PageHeader from '$lib/components/ui/PageHeader.svelte';
	import Panel from '$lib/components/ui/Panel.svelte';
	import { formatDate } from '$lib/format';
	import { m } from '$lib/paraglide/messages.js';
	import { updateKindLabel } from '$lib/portal/update-kinds';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<Seo
	baseUrl={data.baseUrl}
	title={m.nav_updates()}
	description={m.updates_intro()}
	siteName={data.branding.organizationName}
	locale={data.locale}
	locales={data.locales}
	defaultLocale={data.defaultLocale}
/>

<PageHeader size="lg" title={m.nav_updates()} description={m.updates_intro()} />

{#if data.posts.length === 0}
	<EmptyState data-testid="updates-empty" message={m.updates_empty()} />
{:else}
	<ol class="grid gap-4">
		{#each data.posts as post (post.id)}
			<li data-testid="update-{post.slug}" id={post.slug}>
				<Panel>
					<div class="flex flex-wrap items-baseline gap-2">
						<Badge tone="neutral">{updateKindLabel(post.kind)}</Badge>
						<time datetime={post.publishedAt.toISOString()} class="text-base text-ink-muted">
							{formatDate(post.publishedAt, data.locale)}
						</time>
						{#if post.isTranslationFallback}
							<FallbackNotice locale={post.translationLocale} />
						{/if}
					</div>

					<h2 class="mt-2 font-medium">{post.title}</h2>
					<!-- Plain text, for the same reason as the FAQ. -->
					<p class="mt-1 whitespace-pre-line text-ink-muted">{post.body}</p>
				</Panel>
			</li>
		{/each}
	</ol>
{/if}
