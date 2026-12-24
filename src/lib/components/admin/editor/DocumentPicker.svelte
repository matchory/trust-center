<script lang="ts">
	import FileText from '@lucide/svelte/icons/file-text';
	import X from '@lucide/svelte/icons/x';
	import { tick } from 'svelte';
	import { kept } from '#lib/admin/kept.svelte.ts';
	import { m } from '#lib/paraglide/messages.js';
	import SearchToAdd from './SearchToAdd.svelte';

	/**
	 * The hidden inputs are in the server's HTML too: without JavaScript a marker tells the action to
	 * read the `<noscript>` select instead of both.
	 */
	let {
		name,
		options,
		selected,
		label = m.admin_evidence(),
		none = m.admin_evidence_none(),
		add: addLabel = m.admin_evidence_add(),
		href = null,
		baseName = null
	}: {
		name: 'evidence' | 'members';
		options: { id: string; title: string; tier: string }[];
		selected: string[];
		label?: string;
		none?: string;
		add?: string;
		href?: ((id: string) => string) | null;
		/** Posts what the choice started from, so the action can tell what was added and removed. */
		baseName?: string | null;
	} = $props();

	const ids = kept(() => selected);
	let root: HTMLElement;
	let search: { focus: () => void };

	// In the options' order, so adding back what was removed is no change.
	const chosen = $derived(options.filter((option) => ids.current.includes(option.id)));
	const others = $derived(options.filter((option) => !ids.current.includes(option.id)));

	async function changed(next: string[]) {
		ids.current = next;
		await tick();
		root.dispatchEvent(new Event('input', { bubbles: true }));
	}

	const focusRemove = (id: string) =>
		root.querySelector<HTMLButtonElement>(`[data-remove="${id}"]`)?.focus();

	async function add(id: string) {
		await changed([...ids.current, id]);
		focusRemove(id);
	}

	async function remove(id: string) {
		const index = chosen.findIndex((option) => option.id === id);
		const neighbour = chosen[index + 1] ?? chosen[index - 1];
		await changed(ids.current.filter((other) => other !== id));
		if (neighbour) focusRemove(neighbour.id);
		else search.focus();
	}
</script>

<div bind:this={root} class="grid gap-3">
	{#if baseName}
		{#each ids.base as id (id)}
			<input type="hidden" name={baseName} value={id} />
		{/each}
	{/if}
	{#if chosen.length > 0}
		<ul class="flex flex-wrap gap-2">
			{#each chosen as doc (doc.id)}
				<li
					data-testid="{name}-chip-{doc.id}"
					class="inline-flex max-w-full items-center gap-2 rounded-2xl border border-line bg-panel-muted py-1 pr-1 pl-3 text-sm"
				>
					<FileText size={14} class="shrink-0 text-ink-muted" aria-hidden="true" />
					<span class="flex min-w-0 flex-wrap items-baseline gap-x-2">
						{#if href}
							<a href={href(doc.id)} class="text-ink underline underline-offset-4">{doc.title}</a>
						{:else}
							<span class="text-ink">{doc.title}</span>
						{/if}
						<span class="text-ink-muted">{doc.tier}</span>
					</span>
					<button
						type="button"
						class="rounded-full p-1 text-ink-muted hover:bg-panel hover:text-ink"
						data-remove={doc.id}
						aria-label={m.admin_evidence_remove({ title: doc.title })}
						onclick={() => remove(doc.id)}
					>
						<X size={14} aria-hidden="true" />
					</button>
					<input type="hidden" {name} value={doc.id} />
				</li>
			{/each}
		</ul>
	{:else}
		<p class="text-sm text-ink-muted">{none}</p>
	{/if}

	<noscript>
		<input type="hidden" name="_{name}_noscript" value="1" />
		<select
			name="{name}_noscript"
			multiple
			size={Math.min(Math.max(options.length, 2), 8)}
			aria-label={label}
			class="w-full rounded-lg border border-line-strong bg-panel px-2 py-1 text-base text-ink"
		>
			{#each [...chosen, ...others] as option (option.id)}
				<option value={option.id} selected={ids.current.includes(option.id)}>
					{option.title} ({option.tier})
				</option>
			{/each}
		</select>
	</noscript>

	<SearchToAdd
		bind:this={search}
		testId={name}
		label={addLabel}
		searchLabel={m.admin_evidence_search()}
		noMore={m.admin_evidence_no_more()}
		options={others}
		texts={(doc) => [doc.title]}
		onadd={(doc) => add(doc.id)}
	>
		{#snippet option(doc)}
			<span class="text-ink">{doc.title}</span>
			<span class="text-ink-muted">{doc.tier}</span>
		{/snippet}
	</SearchToAdd>
</div>
