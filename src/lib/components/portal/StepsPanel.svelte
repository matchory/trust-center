<script lang="ts">
	import { Check } from '@lucide/svelte';
	import type { HTMLAttributes } from 'svelte/elements';
	import { m } from '#lib/paraglide/messages.js';

	let {
		title,
		steps,
		class: className = '',
		...rest
	}: {
		title: string;
		steps: {
			title: string;
			/** Absent where nothing true can be said, rather than a vague promise. */
			detail?: string;
			state: 'done' | 'current' | 'later';
			/** On the detail, the part that differs between deployments; on the
			 *  title when the step has none. */
			'data-testid'?: string;
		}[];
	} & HTMLAttributes<HTMLElement> = $props();

	const id = $props.id();

	const MARKER = {
		current: 'bg-accent text-accent-ink',
		done: 'bg-ok text-panel',
		later: 'border border-accent/40 bg-panel text-accent'
	};
</script>

<section
	{...rest}
	aria-labelledby="{id}-title"
	class="rounded-[var(--ui-radius)] bg-accent-surface p-6{className ? ` ${className}` : ''}"
>
	<h2 id="{id}-title" class="p-group mb-4">{title}</h2>
	<!-- role="list": preflight removes the list style, and Safari with VoiceOver
	     then drops list semantics, which carry the step order here. -->
	<ol role="list">
		{#each steps as step, index (index)}
			<!-- The connecting line runs from under one marker to the next; the last
			     step has nothing to connect to. -->
			<li
				data-state={step.state}
				aria-current={step.state === 'current' ? 'step' : undefined}
				class="relative grid grid-cols-[28px_1fr] gap-x-3.5 pb-5 last:pb-0 after:absolute after:top-[30px] after:bottom-[2px] after:left-[13px] after:w-0.5 after:bg-accent/30 last:after:hidden"
			>
				<!-- The <ol> already numbers the steps for a screen reader, so the
				     drawn number and check are decoration; "Done" is said in words. -->
				<span
					aria-hidden="true"
					class="row-span-2 grid size-7 place-items-center p-small font-semibold {MARKER[
						step.state
					]}"
				>
					{#if step.state === 'done'}<Check size={16} strokeWidth={2.5} />{:else}{index + 1}{/if}
				</span>
				<span data-testid={step.detail ? undefined : step['data-testid']} class="font-medium">
					{step.title}{#if step.state === 'done'}<span class="sr-only">
							, {m.portal_word_done()}
						</span>{/if}
				</span>
				{#if step.detail}
					<span data-testid={step['data-testid']} class="p-small text-ink-muted">
						{step.detail}
					</span>
				{/if}
			</li>
		{/each}
	</ol>
</section>
