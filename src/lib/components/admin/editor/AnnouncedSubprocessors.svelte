<script lang="ts">
	import { Plus, X } from '@lucide/svelte';
	import { tick } from 'svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import { ANNOUNCED_CHANGES, type AnnouncedChange } from '#lib/content-types.ts';
	import { m } from '#lib/paraglide/messages.js';

	/**
	 * The subprocessors an update names, each with what it announces about them
	 * (owner decision 2026-12-21, "record what each post announces"): a row per
	 * subprocessor with an Addition/Removal segmented choice and a button to stop
	 * naming it, then a search to name one more, as `DocumentPicker` does.
	 *
	 * The set is submitted as one hidden `subprocessor` input per id, and each
	 * direction as the radio pair `direction.<id>`. Both are in the server's
	 * HTML, so a save pressed before the page has hydrated carries the set as
	 * loaded rather than dropping every link. The radios are native, so a
	 * direction can be changed without JavaScript too; naming another one needs
	 * the `<noscript>` select, under a name of its own with a marker the action
	 * prefers when it arrives.
	 */
	let {
		options,
		selected,
		createHref
	}: {
		/** Every subprocessor; `endedAt` decides which change a newly named one starts as. */
		options: { id: string; name: string; endedAt: Date | null }[];
		selected: { id: string; direction: AnnouncedChange }[];
		/** Where a subprocessor is made, when there is none to name. */
		createHref: string;
	} = $props();

	// svelte-ignore state_referenced_locally
	// Seeded once: the editor's discard remounts this component, which puts the
	// loaded set back, and a save reloads data that already matches it.
	let items = $state(selected.map((item) => ({ ...item })));
	let open = $state(false);
	let query = $state('');
	let root: HTMLElement;
	const uid = $props.id();

	const byId = $derived(new Map(options.map((option) => [option.id, option])));
	const named = $derived(
		items.flatMap((item) => {
			const option = byId.get(item.id);
			return option ? [{ ...item, name: option.name }] : [];
		})
	);
	const matches = $derived.by(() => {
		const needle = query.trim().toLocaleLowerCase();
		return options.filter(
			(option) =>
				!items.some((item) => item.id === option.id) &&
				(needle === '' || option.name.toLocaleLowerCase().includes(needle))
		);
	});

	const LABEL: Record<AnnouncedChange, () => string> = {
		added: () => m.admin_update_announced_added(),
		removed: () => m.admin_update_announced_removed()
	};

	// A change made by script fires no `input` event of its own, and the save
	// bar learns of changes only from one bubbling up to the document.
	async function changed(next: typeof items) {
		items = next;
		await tick();
		root.dispatchEvent(new Event('input', { bubbles: true }));
	}

	const focusOn = (selector: string) => root.querySelector<HTMLElement>(selector)?.focus();

	async function add(id: string) {
		open = false;
		query = '';
		// One that has already ended is most likely named for its removal.
		const ended = byId.get(id)?.endedAt;
		const direction: AnnouncedChange = ended && ended <= new Date() ? 'removed' : 'added';
		await changed([...items, { id, direction }]);
		focusOn(`[data-direction="${id}"] input:checked`);
	}

	async function remove(id: string) {
		const index = items.findIndex((item) => item.id === id);
		const neighbour = items[index + 1] ?? items[index - 1];
		await changed(items.filter((item) => item.id !== id));
		if (neighbour) focusOn(`[data-remove="${neighbour.id}"]`);
		else document.getElementById(`${uid}-add`)?.focus();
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
		document.getElementById(`${uid}-add`)?.focus();
	}
</script>

<div bind:this={root} class="grid gap-3">
	{#if options.length === 0}
		<p class="text-sm text-ink-muted" data-testid="announces-no-subprocessors">
			{m.admin_update_announces_no_subprocessors()}
			<a href={createHref} class="underline underline-offset-4">
				{m.admin_update_announces_create()}
			</a>
		</p>
	{:else}
		{#if named.length > 0}
			<ul class="grid gap-2">
				{#each named as item (item.id)}
					<li
						data-testid="announces-row-{item.id}"
						class="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-line px-3 py-2"
					>
						<input type="hidden" name="subprocessor" value={item.id} />
						<span class="min-w-0 flex-1 text-ink">{item.name}</span>
						<fieldset data-direction={item.id}>
							<legend class="sr-only">
								{m.admin_update_announces_change({ name: item.name })}
							</legend>
							<!-- `w-fit`: as wide as its two labels, as `SegmentedChoice` is. -->
							<div class="flex w-fit gap-1 rounded-lg border border-line-strong p-1">
								{#each ANNOUNCED_CHANGES as direction (direction)}
									<label
										data-testid="announces-{item.id}-{direction}"
										class="cursor-pointer rounded-md px-2.5 py-1 text-sm text-ink-muted hover:bg-panel-muted has-checked:bg-accent has-checked:text-accent-ink has-focus-visible:ring-2 has-focus-visible:ring-accent"
									>
										<input
											type="radio"
											name="direction.{item.id}"
											value={direction}
											checked={item.direction === direction}
											class="sr-only"
											onchange={() =>
												(items = items.map((other) =>
													other.id === item.id ? { ...other, direction } : other
												))}
										/>
										{LABEL[direction]()}
									</label>
								{/each}
							</div>
						</fieldset>
						<button
							type="button"
							class="rounded-full p-1 text-ink-muted hover:bg-panel-muted hover:text-ink"
							data-remove={item.id}
							data-testid="announces-remove-{item.id}"
							aria-label={m.admin_update_announces_remove({ name: item.name })}
							onclick={() => remove(item.id)}
						>
							<X size={16} aria-hidden="true" />
						</button>
					</li>
				{/each}
			</ul>
		{:else}
			<p class="text-sm text-ink-muted" data-testid="announces-none">
				{m.admin_update_announces_none()}
			</p>
		{/if}

		<noscript>
			<input type="hidden" name="_subprocessor_noscript" value="1" />
			<select
				name="subprocessor_noscript"
				multiple
				size={Math.min(Math.max(options.length, 2), 8)}
				aria-label={m.admin_announced_subprocessors()}
				class="w-full rounded-lg border border-line-strong bg-panel px-2 py-1 text-base text-ink"
			>
				<!-- The named ones first, so a long list shows what is named without scrolling. -->
				{#each [...named, ...options.filter((option) => !items.some((item) => item.id === option.id))] as option (option.id)}
					<option value={option.id} selected={items.some((item) => item.id === option.id)}>
						{option.name}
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
				data-testid="announces-add"
				aria-expanded={open}
				aria-controls="{uid}-panel"
				onclick={toggle}
			>
				<Plus size={14} aria-hidden="true" />
				{m.admin_update_announces_add()}
			</Button>

			<div id="{uid}-panel" hidden={!open} class="grid gap-2">
				<Input
					id="{uid}-search"
					value={query}
					oninput={(event) => (query = event.currentTarget.value)}
					type="search"
					aria-label={m.admin_update_announces_search()}
					placeholder={m.admin_update_announces_search()}
				/>
				<ul class="grid max-h-60 gap-1 overflow-y-auto">
					{#each matches as option (option.id)}
						<li>
							<button
								type="button"
								data-testid="announces-option-{option.id}"
								class="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm text-ink hover:bg-panel-muted"
								onclick={() => add(option.id)}
							>
								{option.name}
							</button>
						</li>
					{:else}
						<li class="px-3 py-2 text-sm text-ink-muted">
							{query.trim()
								? m.admin_no_matches({ query: query.trim() })
								: m.admin_update_announces_no_more()}
						</li>
					{/each}
				</ul>
			</div>
		</div>
	{/if}
</div>
