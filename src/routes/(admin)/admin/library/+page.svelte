<script lang="ts">
	import Button from '#lib/components/ui/Button.svelte';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { tierLabel } from '#lib/portal/words.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<!-- Read only on purpose: no form here writes, and no row links to an editor,
     because the person this page is for may open no editor. -->
<div data-testid="library">
	<PageHeader title={m.nav_library()} />

	<form method="GET" class="mb-4 flex flex-wrap items-end gap-2" data-testid="library-search">
		<label class="grid max-w-full grid-cols-1 gap-1">
			<span class="text-sm font-medium">{m.admin_library_search_label()}</span>
			<Input
				type="search"
				name="q"
				value={data.q}
				class="w-96 max-w-full"
				data-testid="library-q"
			/>
		</label>
		<Button type="submit" data-testid="library-submit">{m.admin_search()}</Button>
		{#if data.searched}
			<a
				href={localizePath('/admin/library', data.locale)}
				class="text-accent underline underline-offset-4"
				data-testid="library-show-all"
			>
				{m.admin_library_show_all()}
			</a>
		{/if}
	</form>

	{#if data.searched}
		<p class="mb-4 text-sm text-ink-muted" data-testid="library-matches">
			{m.admin_library_matches()}
		</p>
	{/if}

	{#if data.answers.length === 0}
		<EmptyState
			data-testid="library-empty"
			title={data.searched ? null : m.admin_library_empty_title()}
			message={data.searched ? m.admin_library_no_match() : m.admin_library_empty_message()}
		/>
	{:else}
		<ul class="grid gap-3">
			{#each data.answers as answer (answer.id)}
				<li
					class="grid gap-2 rounded-lg border border-line bg-panel p-4"
					data-testid="library-answer-{answer.id}"
				>
					<h2 class="font-medium">{answer.question}</h2>
					<p class="whitespace-pre-line">{answer.answer}</p>
					<p class="flex flex-wrap gap-x-4 gap-y-1 text-sm text-ink-muted">
						<span>{tierLabel(answer.tier, 'list')}</span>
						<span>
							{answer.published ? m.admin_content_state_published() : m.admin_content_state_draft()}
						</span>
						{#if answer.category}<span>{answer.category}</span>{/if}
					</p>
				</li>
			{/each}
		</ul>
	{/if}
</div>
