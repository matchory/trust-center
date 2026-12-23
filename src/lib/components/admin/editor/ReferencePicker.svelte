<script lang="ts">
	import Award from '@lucide/svelte/icons/award';
	import FileText from '@lucide/svelte/icons/file-text';
	import ShieldCheck from '@lucide/svelte/icons/shield-check';
	import X from '@lucide/svelte/icons/x';
	import { tick, type Component } from 'svelte';
	import { kept } from '#lib/admin/kept.svelte.ts';
	import { m } from '#lib/paraglide/messages.js';
	import SearchToAdd from './SearchToAdd.svelte';

	type Kind = 'control' | 'document' | 'certification';
	type Option = { kind: Kind; id: string; title: string };

	let {
		options,
		selected,
		max
	}: {
		options: Option[];
		selected: string[];
		max: number;
	} = $props();

	const KIND: Record<Kind, { label: () => string; icon: Component }> = {
		control: { label: () => m.admin_answer_reference_control(), icon: ShieldCheck },
		document: { label: () => m.admin_answer_reference_document(), icon: FileText },
		certification: { label: () => m.admin_answer_reference_certification(), icon: Award }
	};

	const keyOf = (option: Option) => `${option.kind}:${option.id}`;

	const keys = kept(() => selected);
	let root: HTMLElement;
	let search = $state<{ focus: () => void }>();

	// In the options' order, so adding back what was removed is no change.
	const chosen = $derived(options.filter((option) => keys.current.includes(keyOf(option))));
	const others = $derived(options.filter((option) => !keys.current.includes(keyOf(option))));

	async function changed(next: string[]) {
		keys.current = next;
		await tick();
		root.dispatchEvent(new Event('input', { bubbles: true }));
	}

	const focusRemove = (option: Option) =>
		root.querySelector<HTMLButtonElement>(`[data-remove="${keyOf(option)}"]`)?.focus();

	async function add(option: Option) {
		await changed([...keys.current, keyOf(option)]);
		focusRemove(option);
	}

	async function remove(option: Option) {
		const index = chosen.indexOf(option);
		const neighbour = chosen[index + 1] ?? chosen[index - 1];
		await changed(keys.current.filter((key) => key !== keyOf(option)));
		if (neighbour) focusRemove(neighbour);
		else search?.focus();
	}
</script>

<div bind:this={root} class="grid gap-3">
	{#if chosen.length > 0}
		<ul class="flex flex-wrap gap-2">
			{#each chosen as option (keyOf(option))}
				{@const Icon = KIND[option.kind].icon}
				<li
					data-testid="reference-chip-{option.id}"
					class="inline-flex max-w-full items-center gap-2 rounded-full border border-line bg-panel-muted py-1 pr-1 pl-3 text-sm"
				>
					<Icon size={14} class="shrink-0 text-ink-muted" aria-hidden="true" />
					<span class="min-w-0 truncate text-ink">{option.title}</span>
					<span class="shrink-0 text-ink-muted">{KIND[option.kind].label()}</span>
					<button
						type="button"
						class="shrink-0 rounded-full p-1 text-ink-muted hover:bg-panel hover:text-ink"
						data-remove={keyOf(option)}
						aria-label={m.admin_evidence_remove({ title: option.title })}
						onclick={() => remove(option)}
					>
						<X size={14} aria-hidden="true" />
					</button>
					<input type="hidden" name="reference" value={keyOf(option)} />
				</li>
			{/each}
		</ul>
	{:else}
		<p class="text-sm text-ink-muted">{m.admin_answer_references_none()}</p>
	{/if}

	<noscript>
		<input type="hidden" name="_reference_noscript" value="1" />
		<select
			name="reference_noscript"
			multiple
			size={Math.min(Math.max(options.length, 2), 8)}
			aria-label={m.admin_answer_references()}
			class="w-full rounded-lg border border-line-strong bg-panel px-2 py-1 text-base text-ink"
		>
			{#each [...chosen, ...others] as option (keyOf(option))}
				<option value={keyOf(option)} selected={keys.current.includes(keyOf(option))}>
					{option.title} ({KIND[option.kind].label()})
				</option>
			{/each}
		</select>
	</noscript>

	{#if chosen.length >= max}
		<p class="text-sm text-ink-muted" data-testid="reference-full">
			{m.admin_answer_references_full({ max })}
		</p>
	{:else}
		<SearchToAdd
			bind:this={search}
			testId="reference"
			label={m.admin_answer_reference_add()}
			searchLabel={m.admin_answer_reference_search()}
			noMore={m.admin_answer_reference_no_more()}
			options={others}
			texts={(option) => [option.title, KIND[option.kind].label()]}
			onadd={add}
		>
			{#snippet option(option)}
				{@const Icon = KIND[option.kind].icon}
				<Icon size={14} class="shrink-0 text-ink-muted" aria-hidden="true" />
				<span class="text-ink">{option.title}</span>
				<span class="text-ink-muted">{KIND[option.kind].label()}</span>
			{/snippet}
		</SearchToAdd>
	{/if}
</div>
