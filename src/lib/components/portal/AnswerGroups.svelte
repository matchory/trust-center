<script lang="ts">
	import ChevronDown from '@lucide/svelte/icons/chevron-down';
	import { onMount } from 'svelte';
	import FallbackNotice from '#lib/components/portal/FallbackNotice.svelte';
	import type { PublicAnswerGroup } from '#lib/server/content/answers.ts';

	let { groups }: { groups: PublicAnswerGroup[] } = $props();

	// Not every browser opens a <details> that a fragment names.
	onMount(() => {
		function openTarget() {
			// `#%` is not valid percent-encoding and throws.
			let id: string;
			try {
				id = decodeURIComponent(location.hash.slice(1));
			} catch {
				return;
			}
			const target = id.startsWith('question-') ? document.getElementById(id) : null;
			if (target instanceof HTMLDetailsElement) target.open = true;
		}
		openTarget();
		addEventListener('hashchange', openTarget);
		return () => removeEventListener('hashchange', openTarget);
	});
</script>

{#each groups as group (group.slug)}
	<section class="mb-12" data-testid="faq-category-{group.slug}">
		<h2 class="mb-4 flex flex-wrap items-baseline gap-x-3 p-group">
			<span lang={group.isFallback ? group.nameLocale : undefined}>{group.name}</span>
			{#if group.isFallback}<FallbackNotice locale={group.nameLocale} />{/if}
		</h2>

		<div class="p-card divide-y divide-line overflow-hidden bg-panel">
			{#each group.answers as item (item.id)}
				{@const lang = item.isTranslationFallback ? item.translationLocale : undefined}
				<details class="group" data-testid="answer-{item.slug}" id="question-{item.slug}">
					<summary
						class="flex cursor-pointer list-none items-start gap-4 px-5 py-4 font-medium marker:hidden hover:bg-accent-surface [&::-webkit-details-marker]:hidden"
					>
						<span class="flex-1">
							<span {lang}>{item.question}</span>
							{#if item.isTranslationFallback}
								<FallbackNotice locale={item.translationLocale} />
							{/if}
						</span>
						<ChevronDown
							size={20}
							aria-hidden="true"
							class="mt-0.5 shrink-0 text-ink-muted group-open:rotate-180"
						/>
					</summary>
					<div {lang} class="max-w-[62ch] px-5 pt-2 pr-14 pb-5 whitespace-pre-line">
						{item.answer}
					</div>
				</details>
			{/each}
		</div>
	</section>
{/each}
