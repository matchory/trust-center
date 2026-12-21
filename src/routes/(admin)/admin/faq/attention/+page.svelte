<script lang="ts">
	import { nameOf } from '#lib/admin/names.ts';
	import { stateParts } from '#lib/answers/state-parts.ts';
	import { enhance } from '$app/forms';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import Button from '#lib/components/ui/Button.svelte';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import { formatDay } from '#lib/format.ts';
	import { languageName, localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const writeHref = (gap: { question: string; locale: string }) =>
		`${localizePath('/admin/faq/new', data.locale)}?${new URLSearchParams({
			question: gap.question,
			locale: gap.locale
		})}`;
</script>

<PageHeader title={m.admin_attention()} />

<section class="mb-10 max-w-3xl" data-testid="attention-answers">
	<h2 class="mb-1 text-sm font-semibold">{m.admin_attention_answers_title()}</h2>
	<p class="mb-3 text-sm text-ink-muted">{m.admin_attention_answers_hint()}</p>
	{#if data.answers.length === 0}
		<!-- Every answer is ranked here, so none listed means none written yet. -->
		<Panel>
			<EmptyState
				data-testid="attention-answers-empty"
				title={m.admin_faq_empty_title()}
				message={m.admin_attention_answers_empty()}
			>
				<Button variant="secondary" href={localizePath('/admin/faq/new', data.locale)}>
					{m.admin_faq_empty_action()}
				</Button>
			</EmptyState>
		</Panel>
	{:else}
		<ul class="grid gap-2">
			{#each data.answers as item (item.id)}
				<li data-testid="attention-answer-{item.slug}">
					<Panel>
						<a
							href={localizePath(`/admin/faq/${item.id}`, data.locale)}
							class="font-medium underline underline-offset-4"
						>
							{nameOf(item.questions, data.locale, data.defaultLocale) ?? item.slug}
						</a>
						<!-- Commas, not middle dots: the parts read as one sentence. -->
						<p class="mt-1 text-sm text-ink-muted">
							{stateParts(item.state, item.reviewedAt, data.locale).join(', ')}
						</p>
					</Panel>
				</li>
			{/each}
		</ul>
	{/if}
</section>

<section class="max-w-3xl" data-testid="attention-gaps">
	<h2 class="mb-1 text-sm font-semibold">{m.admin_attention_gaps_title()}</h2>
	<p class="mb-3 text-sm text-ink-muted">{m.admin_attention_gaps_hint()}</p>
	{#if form?.saved}
		<p role="status" data-testid="gap-dismissed" class="mb-3 text-sm">
			{m.admin_attention_gap_dismissed()}
		</p>
	{/if}
	{#if data.gaps.length === 0}
		<Panel>
			<EmptyState
				data-testid="attention-gaps-empty"
				title={m.admin_attention_gaps_empty()}
				message={m.admin_attention_gaps_empty_message()}
			/>
		</Panel>
	{:else}
		<ul class="grid gap-2">
			{#each data.gaps as gap (gap.id)}
				<li data-testid="gap-{gap.id}">
					<Panel>
						<p class="font-medium">{gap.question}</p>
						<p class="mt-1 text-sm text-ink-muted">
							{m.admin_attention_gap_meta_language({
								language: languageName(gap.locale, data.locale),
								meta: m.admin_attention_gap_meta({
									count: gap.count,
									date: formatDay(new Date(gap.lastAt), data.locale)
								})
							})}
						</p>
						<div class="mt-2 flex gap-2">
							<Button href={writeHref(gap)} data-testid="gap-write">
								{m.admin_attention_gap_write()}
							</Button>
							<form method="POST" action="?/dismiss" use:enhance={guardSubmit}>
								<input type="hidden" name="id" value={gap.id} />
								<Button data-testid="gap-dismiss-{gap.id}">
									{m.admin_attention_gap_dismiss()}
								</Button>
							</form>
						</div>
					</Panel>
				</li>
			{/each}
		</ul>
	{/if}
</section>
