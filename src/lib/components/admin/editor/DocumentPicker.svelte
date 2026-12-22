<script lang="ts">
	import { FileText, Plus, X } from '@lucide/svelte';
	import { tick } from 'svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import { m } from '#lib/paraglide/messages.js';

	/**
	 * Linked documents as chips, and a search to link one more (spec "The
	 * editor": a chip per document with its tier and a remove button, and a
	 * "+ Dokument verknüpfen" button). The tier is a muted word beside the title,
	 * set apart by the gap, never by a middle dot; the native option, which can
	 * hold no second span, puts it in parentheses.
	 *
	 * The selection is submitted as one hidden input per id, in the order shown,
	 * because the operation takes the complete set every time. The search input
	 * has no name, so typing in it is never a change the save bar counts.
	 *
	 * Without JavaScript the chips cannot change, so a native multiple select
	 * inside `<noscript>` carries the selection instead, under a name of its own
	 * and with a marker the action prefers when it arrives. The hidden inputs
	 * are in the server's HTML regardless: a save pressed before the page has
	 * hydrated must carry the current set, or it would unlink every document.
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
		/** Also the prefix of the picker's test ids. */
		name: 'evidence' | 'members';
		/** Every document that can be linked; `tier` is already the word a person reads. */
		options: { id: string; title: string; tier: string }[];
		selected: string[];
		/** What the selection is, for the no-JavaScript list. */
		label?: string;
		/** Said while nothing is selected. */
		none?: string;
		/** The button that opens the search. */
		add?: string;
		/**
		 * Where a chosen document's title leads, when the list is also the way to
		 * them. The link is the title alone and the remove button keeps its own
		 * name ("… entfernen"), so the two are separate stops for a keyboard and
		 * read apart by a screen reader.
		 */
		href?: ((id: string) => string) | null;
	} = $props();

	// svelte-ignore state_referenced_locally
	// Seeded from the loaded set. The editor's discard remounts this component;
	// a save reloads the set as stored, which can hold a document somebody else
	// added meanwhile, so it is drawn from that again. Left as it was, the next
	// change here would submit that document as taken out.
	let ids = $state([...selected]);
	// svelte-ignore state_referenced_locally
	let loaded = selected;
	$effect.pre(() => {
		if (selected === loaded) return;
		loaded = selected;
		ids = [...selected];
	});
	let open = $state(false);
	let query = $state('');
	let root: HTMLElement;
	const uid = $props.id();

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

	// Focus stays with the picker: the button pressed is gone after either
	// change, and without this it falls to the page's body.
	const focusRemove = (id: string) =>
		root.querySelector<HTMLButtonElement>(`[data-remove="${id}"]`)?.focus();
	const focusAdd = () => document.getElementById(`${uid}-add`)?.focus();

	async function add(id: string) {
		open = false;
		query = '';
		await changed([...ids, id]);
		focusRemove(id);
	}

	async function remove(id: string) {
		const index = ids.indexOf(id);
		const neighbour = ids[index + 1] ?? ids[index - 1];
		await changed(ids.filter((other) => other !== id));
		if (neighbour) focusRemove(neighbour);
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
		// Inside the editor's form: Escape must close the list, nothing more.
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
					<!-- The tier under a title that fills the line, beside one that does not. -->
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
			<!-- The linked ones first, so a long list shows what is linked without scrolling. -->
			{#each [...chosen, ...options.filter((option) => !ids.includes(option.id))] as option (option.id)}
				<option value={option.id} selected={ids.includes(option.id)}>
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
