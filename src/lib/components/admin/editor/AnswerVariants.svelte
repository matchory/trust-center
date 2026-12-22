<script lang="ts">
	import { Plus, Undo2, X } from '@lucide/svelte';
	import { onMount, tick } from 'svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Select from '#lib/components/ui/Select.svelte';
	import { languageName } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';

	/**
	 * Other ways an answer's question is asked, edited with the rest of the
	 * answer and saved by its one save.
	 *
	 * A removal is posted by name, `variant_remove=<id>`, never inferred from
	 * what is missing: a phrasing an agent added after the page loaded is not
	 * on it, and must not be deleted by a save that never showed it. A new one
	 * is `variantLocale` and `variantQuestion`, paired by position. Without
	 * JavaScript each phrasing has a checkbox under the same name inside
	 * `<noscript>`, and the blank row at the end, which the server draws, adds
	 * one.
	 */
	type Saved = { id: string; locale: string; question: string; source: string };

	let {
		variants,
		locales,
		locale,
		max,
		cap
	}: {
		variants: Saved[];
		/** The enabled locales a phrasing can be in. */
		locales: readonly string[];
		/** The console's language: the names of the languages, and the new row's first choice. */
		locale: string;
		/** The longest phrasing the operation keeps. */
		max: number;
		/** The most phrasings an answer holds. */
		cap: number;
	} = $props();

	const SOURCE: Record<string, () => string> = {
		staff: () => m.admin_answer_variant_source_staff(),
		agent: () => m.admin_answer_variant_source_agent(),
		import: () => m.admin_answer_variant_source_import(),
		service: () => m.admin_answer_variant_source_service()
	};

	// What the person staged since the phrasings were loaded. The editor's
	// discard remounts this component, which forgets it; a save reloads the
	// phrasings, which then hold what was staged, so it is forgotten then too.
	let removed = $state<string[]>([]);
	let added = $state<{ key: number; locale: string; question: string }[]>([]);
	// svelte-ignore state_referenced_locally
	let loaded = variants;
	$effect.pre(() => {
		if (variants === loaded) return;
		loaded = variants;
		removed = [];
		added = [];
	});
	// svelte-ignore state_referenced_locally
	let draftLocale = $state(locales.includes(locale) ? locale : (locales[0] ?? ''));
	let draft = $state('');
	let interactive = $state(false);
	onMount(() => (interactive = true));
	let next = 0;
	let root: HTMLElement;
	const uid = $props.id();

	const count = $derived(variants.length - removed.length + added.length);

	// A change made by script fires no `input` event of its own, and the save
	// bar learns of changes only from one bubbling up to the document.
	async function changed() {
		await tick();
		root.dispatchEvent(new Event('input', { bubbles: true }));
	}

	async function toggle(id: string) {
		removed = removed.includes(id) ? removed.filter((other) => other !== id) : [...removed, id];
		await changed();
		root.querySelector<HTMLButtonElement>(`[data-variant="${id}"]`)?.focus();
	}

	async function add() {
		const question = draft.trim();
		if (!question) return;
		added = [...added, { key: next++, locale: draftLocale, question }];
		draft = '';
		await changed();
		document.getElementById(`${uid}-question`)?.focus();
	}

	async function drop(key: number) {
		added = added.filter((item) => item.key !== key);
		await changed();
		document.getElementById(`${uid}-question`)?.focus();
	}

	function enter(event: KeyboardEvent) {
		// Inside the editor's form: Enter adds the phrasing rather than saving.
		if (event.key !== 'Enter' || !interactive) return;
		event.preventDefault();
		void add();
	}
</script>

<div bind:this={root} class="grid gap-3">
	{#if variants.length === 0 && added.length === 0}
		<p class="text-sm text-ink-muted">{m.admin_answer_variants_empty()}</p>
	{:else}
		<ul class="grid gap-2">
			{#each variants as variant (variant.id)}
				{@const gone = removed.includes(variant.id)}
				<!-- The phrasing on a line of its own, what it is below it: beside a
				     badge and its source the text was squeezed a word per line on a phone. -->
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
					{#if gone}<input type="hidden" name="variant_remove" value={variant.id} />{/if}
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
							onclick={() => toggle(variant.id)}
						>
							{#if gone}<Undo2 size={14} aria-hidden="true" />{:else}<X
									size={14}
									aria-hidden="true"
								/>{/if}
						</Button>
					{/if}
					<noscript>
						<label class="flex items-center gap-1.5 text-ink-muted">
							<input type="checkbox" name="variant_remove" value={variant.id} />
							{m.admin_answer_variant_remove_noscript()}
						</label>
					</noscript>
				</li>
			{/each}
			{#each added as item (item.key)}
				<li class="flex items-start gap-3 text-sm" data-testid="answer-variant-new">
					<span class="grid min-w-0 flex-1 gap-0.5">
						<span class="text-ink">{item.question}</span>
						<span class="text-ink-muted">
							{languageName(item.locale, locale)}, {m.admin_answer_variant_unsaved()}
						</span>
					</span>
					<input type="hidden" name="variantLocale" value={item.locale} />
					<input type="hidden" name="variantQuestion" value={item.question} />
					<Button
						type="button"
						variant="ghost"
						size="sm"
						aria-label={m.admin_answer_variant_remove({ question: item.question })}
						onclick={() => drop(item.key)}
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
				value={draftLocale}
				onchange={(event) => (draftLocale = (event.currentTarget as HTMLSelectElement).value)}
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
				value={draft}
				oninput={(event) => (draft = event.currentTarget.value)}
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
					disabled={!draft.trim()}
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
