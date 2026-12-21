<script lang="ts">
	import { FileText, Plus, X } from '@lucide/svelte';
	import { tick } from 'svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import { m } from '#lib/paraglide/messages.js';

	/**
	 * Linked documents as chips, and a search to link one more (spec "The
	 * editor": "Nachweise: [AVV · Auf Anfrage ✕] [+ Dokument verknüpfen]").
	 *
	 * The selection is submitted as one hidden input per id, in the order shown,
	 * because the operation takes the complete set every time. The search input
	 * has no name, so typing in it is never a change the save bar counts.
	 */
	let {
		name,
		options,
		selected
	}: {
		name: 'evidence';
		/** Every document that can be linked; `tier` is already the word a person reads. */
		options: { id: string; title: string; tier: string }[];
		selected: string[];
	} = $props();

	// svelte-ignore state_referenced_locally
	// Seeded once: the editor's discard remounts this component, which is what
	// puts the loaded selection back, and a save reloads the page's data into a
	// selection that already matches it.
	let ids = $state([...selected]);
	let open = $state(false);
	let query = $state('');
	let root: HTMLElement;

	const byId = $derived(new Map(options.map((option) => [option.id, option])));
	const chosen = $derived(ids.flatMap((id) => byId.get(id) ?? []));
	const matches = $derived.by(() => {
		const needle = query.trim().toLocaleLowerCase();
		return options.filter(
			(option) =>
				!ids.includes(option.id) &&
				(needle === '' || option.title.toLocaleLowerCase().includes(needle))
		);
	});

	// A change made by script fires no `input` event of its own, and the save
	// bar learns of changes only from one bubbling up to the document.
	async function changed(next: string[]) {
		ids = next;
		await tick();
		root.dispatchEvent(new Event('input', { bubbles: true }));
	}

	async function add(id: string) {
		open = false;
		query = '';
		await changed([...ids, id]);
	}

	async function toggle() {
		open = !open;
		if (!open) return;
		await tick();
		root.querySelector<HTMLInputElement>('input[type="search"]')?.focus();
	}
</script>

<div bind:this={root} class="grid gap-3">
	{#if chosen.length > 0}
		<ul class="flex flex-wrap gap-2">
			{#each chosen as doc (doc.id)}
				<li
					data-testid="evidence-chip-{doc.id}"
					class="inline-flex items-center gap-2 rounded-full border border-line bg-panel-muted py-1 pr-1 pl-3 text-sm"
				>
					<FileText size={14} class="shrink-0 text-ink-muted" aria-hidden="true" />
					<span class="text-ink">{doc.title}</span>
					<span class="text-ink-muted">· {doc.tier}</span>
					<button
						type="button"
						class="rounded-full p-1 text-ink-muted hover:bg-panel hover:text-ink"
						aria-label={m.admin_evidence_remove({ title: doc.title })}
						onclick={() => changed(ids.filter((id) => id !== doc.id))}
					>
						<X size={14} aria-hidden="true" />
					</button>
					<input type="hidden" {name} value={doc.id} />
				</li>
			{/each}
		</ul>
	{:else}
		<p class="text-sm text-ink-muted">{m.admin_evidence_none()}</p>
	{/if}

	<div class="grid gap-2">
		<Button
			type="button"
			size="sm"
			variant="ghost"
			class="justify-self-start"
			data-testid="evidence-add"
			aria-expanded={open}
			onclick={toggle}
		>
			<Plus size={14} aria-hidden="true" />
			{m.admin_evidence_add()}
		</Button>

		{#if open}
			<Input
				bind:value={query}
				type="search"
				aria-label={m.admin_evidence_search()}
				placeholder={m.admin_evidence_search()}
			/>
			<ul class="grid max-h-60 gap-1 overflow-y-auto">
				{#each matches as option (option.id)}
					<li>
						<button
							type="button"
							data-testid="evidence-option-{option.id}"
							class="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm hover:bg-panel-muted"
							onclick={() => add(option.id)}
						>
							<span class="text-ink">{option.title}</span>
							<span class="text-ink-muted">· {option.tier}</span>
						</button>
					</li>
				{:else}
					{#if query.trim()}
						<li class="px-3 py-2 text-sm text-ink-muted">
							{m.admin_no_matches({ query: query.trim() })}
						</li>
					{/if}
				{/each}
			</ul>
		{/if}
	</div>
</div>
