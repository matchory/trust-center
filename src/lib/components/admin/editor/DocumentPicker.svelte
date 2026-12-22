<script lang="ts">
	import { FileText, Plus, X } from '@lucide/svelte';
	import { tick } from 'svelte';
	import { kept } from '#lib/admin/kept.svelte.ts';
	import Button from '#lib/components/ui/Button.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import { m } from '#lib/paraglide/messages.js';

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
		href = null
	}: {
		name: 'evidence' | 'members';
		options: { id: string; title: string; tier: string }[];
		selected: string[];
		label?: string;
		none?: string;
		add?: string;
		href?: ((id: string) => string) | null;
	} = $props();

	const ids = kept(() => selected);
	let open = $state(false);
	let query = $state('');
	let root: HTMLElement;
	const uid = $props.id();

	// In the options' order, so adding back what was removed is no change.
	const chosen = $derived(options.filter((option) => ids.current.includes(option.id)));
	const matches = $derived.by(() => {
		const needle = query.trim().toLocaleLowerCase();
		return options.filter(
			(option) =>
				!ids.current.includes(option.id) &&
				(needle === '' || option.title.toLocaleLowerCase().includes(needle))
		);
	});

	async function changed(next: string[]) {
		ids.current = next;
		await tick();
		root.dispatchEvent(new Event('input', { bubbles: true }));
	}

	const focusRemove = (id: string) =>
		root.querySelector<HTMLButtonElement>(`[data-remove="${id}"]`)?.focus();
	const focusAdd = () => document.getElementById(`${uid}-add`)?.focus();

	async function add(id: string) {
		open = false;
		query = '';
		await changed([...ids.current, id]);
		focusRemove(id);
	}

	async function remove(id: string) {
		const index = chosen.findIndex((option) => option.id === id);
		const neighbour = chosen[index + 1] ?? chosen[index - 1];
		await changed(ids.current.filter((other) => other !== id));
		if (neighbour) focusRemove(neighbour.id);
		else focusAdd();
	}

	async function toggle() {
		open = !open;
		if (!open) return;
		await tick();
		document.getElementById(`${uid}-search`)?.focus();
	}

	function close(event: KeyboardEvent) {
		if (event.key !== 'Escape' || !open) return;
		event.preventDefault();
		open = false;
		query = '';
		focusAdd();
	}
</script>

<div bind:this={root} class="grid gap-3">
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
			{#each [...chosen, ...options.filter((option) => !ids.current.includes(option.id))] as option (option.id)}
				<option value={option.id} selected={ids.current.includes(option.id)}>
					{option.title} ({option.tier})
				</option>
			{/each}
		</select>
	</noscript>

	<!-- svelte-ignore a11y_no_static_element_interactions -->
	<div class="grid gap-2" onkeydown={close}>
		<Button
			type="button"
			size="sm"
			variant="ghost"
			class="justify-self-start"
			id="{uid}-add"
			data-testid="{name}-add"
			aria-expanded={open}
			aria-controls="{uid}-panel"
			onclick={toggle}
		>
			<Plus size={14} aria-hidden="true" />
			{addLabel}
		</Button>

		<div id="{uid}-panel" hidden={!open} class="grid gap-2">
			<Input
				id="{uid}-search"
				value={query}
				oninput={(event) => (query = event.currentTarget.value)}
				type="search"
				aria-label={m.admin_evidence_search()}
				placeholder={m.admin_evidence_search()}
			/>
			<ul class="grid max-h-60 gap-1 overflow-y-auto">
				{#each matches as option (option.id)}
					<li>
						<button
							type="button"
							data-testid="{name}-option-{option.id}"
							class="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm hover:bg-panel-muted"
							onclick={() => add(option.id)}
						>
							<span class="text-ink">{option.title}</span>
							<span class="text-ink-muted">{option.tier}</span>
						</button>
					</li>
				{:else}
					<li class="px-3 py-2 text-sm text-ink-muted" data-testid="{name}-none-left">
						{query.trim()
							? m.admin_no_matches({ query: query.trim() })
							: m.admin_evidence_no_more()}
					</li>
				{/each}
			</ul>
		</div>
	</div>
</div>
