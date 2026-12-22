<script lang="ts">
	import { Award, FileText, Plus, ShieldCheck, X } from '@lucide/svelte';
	import { tick, type Component } from 'svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import { m } from '#lib/paraglide/messages.js';

	/**
	 * What an FAQ answer cites, as chips, and a search over controls, documents
	 * and certifications to cite one more: `DocumentPicker`'s pattern, with the
	 * kind beside each title in place of the tier. The kind is a muted word set
	 * apart by the gap, never by a middle dot; the native option, which can hold
	 * no second span, puts it in parentheses.
	 *
	 * Each citation is one hidden input `reference=<kind>:<id>`, in the order
	 * shown, because `answers.set_references` takes the complete set every
	 * time. The search input has no name, so typing in it is never a change the
	 * save bar counts.
	 *
	 * Without JavaScript the chips cannot change, so a native multiple select
	 * inside `<noscript>` carries the set instead, under a name of its own and
	 * with a marker the action prefers when it arrives. The hidden inputs are in
	 * the server's HTML regardless: a save pressed before the page has hydrated
	 * must carry the current set, or it would drop every citation.
	 */
	type Kind = 'control' | 'document' | 'certification';
	type Option = { kind: Kind; id: string; title: string };

	let {
		options,
		selected,
		max
	}: {
		/** Everything that can be cited, already named as a person reads it. */
		options: Option[];
		/** The saved citations, as `kind:id`. */
		selected: string[];
		/** The most citations the operation keeps. */
		max: number;
	} = $props();

	const KIND: Record<Kind, { label: () => string; icon: Component }> = {
		control: { label: () => m.admin_answer_reference_control(), icon: ShieldCheck },
		document: { label: () => m.admin_answer_reference_document(), icon: FileText },
		certification: { label: () => m.admin_answer_reference_certification(), icon: Award }
	};

	const keyOf = (option: Pick<Option, 'kind' | 'id'>) => `${option.kind}:${option.id}`;

	// svelte-ignore state_referenced_locally
	// Seeded from the loaded set. The editor's discard remounts this component;
	// a save reloads the set as stored, a citation of something deleted
	// meanwhile left out, so it is drawn from that again.
	let keys = $state([...selected]);
	// svelte-ignore state_referenced_locally
	let loaded = selected;
	$effect.pre(() => {
		if (selected === loaded) return;
		loaded = selected;
		keys = [...selected];
	});
	let open = $state(false);
	let query = $state('');
	let root: HTMLElement;
	const uid = $props.id();

	const byKey = $derived(new Map(options.map((option) => [keyOf(option), option])));
	const chosen = $derived(keys.flatMap((key) => byKey.get(key) ?? []));
	const full = $derived(keys.length >= max);
	const matches = $derived.by(() => {
		const needle = query.trim().toLocaleLowerCase();
		return options.filter(
			(option) =>
				!keys.includes(keyOf(option)) &&
				(needle === '' ||
					option.title.toLocaleLowerCase().includes(needle) ||
					KIND[option.kind].label().toLocaleLowerCase().includes(needle))
		);
	});

	// A change made by script fires no `input` event of its own, and the save
	// bar learns of changes only from one bubbling up to the document.
	async function changed(next: string[]) {
		keys = next;
		await tick();
		root.dispatchEvent(new Event('input', { bubbles: true }));
	}

	// Focus stays with the picker: the button pressed is gone after either
	// change, and without this it falls to the page's body.
	const focusRemove = (key: string) =>
		root.querySelector<HTMLButtonElement>(`[data-remove="${key}"]`)?.focus();
	const focusAdd = () => document.getElementById(`${uid}-add`)?.focus();

	async function add(key: string) {
		open = false;
		query = '';
		await changed([...keys, key]);
		focusRemove(key);
	}

	async function remove(key: string) {
		const index = keys.indexOf(key);
		const neighbour = keys[index + 1] ?? keys[index - 1];
		await changed(keys.filter((other) => other !== key));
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
						onclick={() => remove(keyOf(option))}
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
			<!-- The cited ones first, so a long list shows what is cited without scrolling. -->
			{#each [...chosen, ...options.filter((option) => !keys.includes(keyOf(option)))] as option (keyOf(option))}
				<option value={keyOf(option)} selected={keys.includes(keyOf(option))}>
					{option.title} ({KIND[option.kind].label()})
				</option>
			{/each}
		</select>
	</noscript>

	{#if full}
		<p class="text-sm text-ink-muted" data-testid="reference-full">
			{m.admin_answer_references_full({ max })}
		</p>
	{:else}
		<!-- svelte-ignore a11y_no_static_element_interactions -->
		<div class="grid gap-2" onkeydown={close}>
			<Button
				type="button"
				size="sm"
				variant="ghost"
				class="justify-self-start"
				id="{uid}-add"
				data-testid="reference-add"
				aria-expanded={open}
				aria-controls="{uid}-panel"
				onclick={toggle}
			>
				<Plus size={14} aria-hidden="true" />
				{m.admin_answer_reference_add()}
			</Button>

			<div id="{uid}-panel" hidden={!open} class="grid gap-2">
				<Input
					id="{uid}-search"
					value={query}
					oninput={(event) => (query = event.currentTarget.value)}
					type="search"
					aria-label={m.admin_answer_reference_search()}
					placeholder={m.admin_answer_reference_search()}
				/>
				<ul class="grid max-h-60 gap-1 overflow-y-auto">
					{#each matches as option (keyOf(option))}
						{@const Icon = KIND[option.kind].icon}
						<li>
							<button
								type="button"
								data-testid="reference-option-{option.id}"
								class="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm hover:bg-panel-muted"
								onclick={() => add(keyOf(option))}
							>
								<Icon size={14} class="shrink-0 text-ink-muted" aria-hidden="true" />
								<span class="text-ink">{option.title}</span>
								<span class="text-ink-muted">{KIND[option.kind].label()}</span>
							</button>
						</li>
					{:else}
						<li class="px-3 py-2 text-sm text-ink-muted" data-testid="reference-none-left">
							{query.trim()
								? m.admin_no_matches({ query: query.trim() })
								: m.admin_answer_reference_no_more()}
						</li>
					{/each}
				</ul>
			</div>
		</div>
	{/if}
</div>
