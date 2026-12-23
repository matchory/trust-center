<script lang="ts">
	import Plus from '@lucide/svelte/icons/plus';
	import Undo2 from '@lucide/svelte/icons/undo-2';
	import X from '@lucide/svelte/icons/x';
	import { onMount, tick } from 'svelte';
	import { variantKey } from '#lib/admin/answers.ts';
	import { kept } from '#lib/admin/kept.svelte.ts';
	import { submitGuard } from '#lib/admin/submit-guard.svelte.ts';
	import Button from '#lib/components/ui/Button.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Select from '#lib/components/ui/Select.svelte';
	import { languageName } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';

	type Phrasing = { locale: string; question: string };

	let {
		variants,
		locales,
		locale,
		max,
		cap
	}: {
		variants: (Phrasing & { id: string; source: string })[];
		locales: readonly string[];
		locale: string;
		max: number;
		cap: number;
	} = $props();

	const SOURCE: Record<string, () => string> = {
		staff: () => m.admin_answer_variant_source_staff(),
		agent: () => m.admin_answer_variant_source_agent(),
		import: () => m.admin_answer_variant_source_import(),
		service: () => m.admin_answer_variant_source_service()
	};

	const untouched = $derived.by(() => {
		void variants;
		return {
			choices: [] as (Phrasing & { wanted: boolean })[],
			draft: { locale: locales.includes(locale) ? locale : (locales[0] ?? ''), question: '' }
		};
	});
	const edits = kept(() => untouched);

	let interactive = $state(false);
	onMount(() => (interactive = true));
	let root: HTMLElement;
	const uid = $props.id();

	const added = $derived(edits.current.choices.filter((choice) => choice.wanted));
	const removed = $derived(
		edits.current.choices.filter((choice) => !choice.wanted).map(variantKey)
	);
	const listed = $derived(new Set(variants.map(variantKey)));
	// One that a save has written meanwhile is still posted, and is drawn in the list instead.
	const unsaved = $derived(added.filter((item) => !listed.has(variantKey(item))));
	const count = $derived(
		variants.filter((variant) => !removed.includes(variantKey(variant))).length + unsaved.length
	);

	async function choose({ locale, question }: Phrasing, wanted: boolean, focusOn: string) {
		const key = variantKey({ locale, question });
		const others = edits.current.choices.filter((choice) => variantKey(choice) !== key);
		// During a save the list is out of date, so a choice that seems to change nothing may do so.
		const choices =
			submitGuard.busy || listed.has(key) !== wanted
				? [...others, { locale, question, wanted }]
				: others;
		edits.current = { ...edits.current, choices };
		await tick();
		root.dispatchEvent(new Event('input', { bubbles: true }));
		root.querySelector<HTMLElement>(focusOn)?.focus();
	}

	const draft = (change: Partial<Phrasing>) =>
		(edits.current = { ...edits.current, draft: { ...edits.current.draft, ...change } });

	const FIELD = `#${uid}-question`;

	function add() {
		const { locale, question } = edits.current.draft;
		if (!question.trim()) return;
		draft({ question: '' });
		void choose({ locale, question: question.trim() }, true, FIELD);
	}

	function enter(event: KeyboardEvent) {
		if (event.key !== 'Enter' || !interactive) return;
		event.preventDefault();
		add();
	}
</script>

<div bind:this={root} class="grid gap-3">
	{#each removed as key (key)}<input type="hidden" name="variant_remove" value={key} />{/each}
	{#each added as item (variantKey(item))}
		<input type="hidden" name="variantLocale" value={item.locale} />
		<input type="hidden" name="variantQuestion" value={item.question} />
	{/each}

	{#if variants.length === 0 && unsaved.length === 0}
		<p class="text-sm text-ink-muted">{m.admin_answer_variants_empty()}</p>
	{:else}
		<ul class="grid gap-2">
			{#each variants as variant (variant.id)}
				{@const gone = removed.includes(variantKey(variant))}
				<li class="flex items-start gap-3 text-sm" data-testid="answer-variant-{variant.id}">
					<span class="grid min-w-0 flex-1 gap-0.5">
						<span class={gone ? 'text-ink-muted line-through' : 'text-ink'}>
							{variant.question}
						</span>
						<span class="text-ink-muted">
							{[languageName(variant.locale, locale), SOURCE[variant.source]?.()]
								.filter(Boolean)
								.join(', ')}
						</span>
					</span>
					{#if interactive}
						<Button
							type="button"
							variant="ghost"
							size="sm"
							data-variant={variant.id}
							data-testid="answer-variant-delete-{variant.id}"
							aria-label={gone
								? m.admin_answer_variant_keep({ question: variant.question })
								: m.admin_answer_variant_remove({ question: variant.question })}
							onclick={() => choose(variant, gone, `[data-variant="${variant.id}"]`)}
						>
							{#if gone}<Undo2 size={14} aria-hidden="true" />{:else}<X
									size={14}
									aria-hidden="true"
								/>{/if}
						</Button>
					{/if}
					<noscript>
						<label class="flex items-center gap-1.5 text-ink-muted">
							<input type="checkbox" name="variant_remove" value={variantKey(variant)} />
							{m.admin_answer_variant_remove_noscript()}
						</label>
					</noscript>
				</li>
			{/each}
			{#each unsaved as item (variantKey(item))}
				<li class="flex items-start gap-3 text-sm" data-testid="answer-variant-new">
					<span class="grid min-w-0 flex-1 gap-0.5">
						<span class="text-ink">{item.question}</span>
						<span class="text-ink-muted">
							{languageName(item.locale, locale)}, {m.admin_answer_variant_unsaved()}
						</span>
					</span>
					<Button
						type="button"
						variant="ghost"
						size="sm"
						aria-label={m.admin_answer_variant_remove({ question: item.question })}
						onclick={() => choose(item, false, FIELD)}
					>
						<X size={14} aria-hidden="true" />
					</Button>
				</li>
			{/each}
		</ul>
	{/if}

	{#if count < cap}
		<div class="flex flex-wrap items-center gap-2">
			<Select
				name="variantLocale"
				value={edits.current.draft.locale}
				onchange={(event) => draft({ locale: event.currentTarget.value })}
				aria-label={m.admin_answer_variant_language()}
				data-testid="answer-variant-locale"
			>
				{#each locales as option (option)}
					<option value={option}>{languageName(option, locale)}</option>
				{/each}
			</Select>
			<Input
				id="{uid}-question"
				name="variantQuestion"
				value={edits.current.draft.question}
				oninput={(event) => draft({ question: event.currentTarget.value })}
				maxlength={max}
				aria-label={m.admin_answer_variant_question()}
				placeholder={m.admin_placeholder_variant()}
				class="min-w-48 flex-1"
				data-testid="answer-variant-question"
				onkeydown={enter}
			/>
			{#if interactive}
				<Button
					type="button"
					size="sm"
					variant="ghost"
					data-testid="answer-variant-add"
					disabled={!edits.current.draft.question.trim()}
					onclick={add}
				>
					<Plus size={14} aria-hidden="true" />
					{m.admin_answer_variant_add()}
				</Button>
			{/if}
		</div>
	{:else}
		<p class="text-sm text-ink-muted">{m.admin_answer_variants_full({ max: cap })}</p>
	{/if}
</div>
