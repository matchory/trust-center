<script lang="ts">
	import X from '@lucide/svelte/icons/x';
	import { tick } from 'svelte';
	import { kept } from '#lib/admin/kept.svelte.ts';
	import { ANNOUNCED_CHANGES, type AnnouncedChange } from '#lib/content-types.ts';
	import { m } from '#lib/paraglide/messages.js';
	import SearchToAdd from './SearchToAdd.svelte';
	import SegmentedChoice from './SegmentedChoice.svelte';

	type Option = { id: string; name: string; endedAt: Date | null };
	type Item = { id: string; direction: AnnouncedChange };

	let {
		options,
		selected,
		createHref
	}: {
		options: Option[];
		selected: Item[];
		createHref: string;
	} = $props();

	const items = kept(() => selected);
	let root: HTMLElement;
	let search = $state<{ focus: () => void }>();

	// In the options' order, so adding back what was removed is no change.
	const named = $derived(
		options.flatMap((option) => {
			const item = items.current.find((other) => other.id === option.id);
			return item ? [{ ...item, name: option.name }] : [];
		})
	);
	const others = $derived(
		options.filter((option) => !items.current.some((item) => item.id === option.id))
	);

	const LABEL: Record<AnnouncedChange, () => string> = {
		added: m.admin_update_announced_added,
		removed: m.admin_update_announced_removed
	};
	const DIRECTIONS = ANNOUNCED_CHANGES.map((value) => ({ value, label: LABEL[value]() }));

	async function changed(next: Item[]) {
		items.current = next;
		await tick();
		root.dispatchEvent(new Event('input', { bubbles: true }));
	}

	const focusOn = (selector: string) => root.querySelector<HTMLElement>(selector)?.focus();

	async function add({ id, endedAt }: Option) {
		const direction = endedAt && endedAt <= new Date() ? 'removed' : 'added';
		await changed([...items.current, { id, direction }]);
		focusOn(`[data-direction="${id}"] input:checked`);
	}

	async function remove(id: string) {
		const index = named.findIndex((item) => item.id === id);
		const neighbour = named[index + 1] ?? named[index - 1];
		await changed(items.current.filter((item) => item.id !== id));
		if (neighbour) focusOn(`[data-remove="${neighbour.id}"]`);
		else search?.focus();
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
						<div data-direction={item.id}>
							<SegmentedChoice
								legend={m.admin_update_announces_change({ name: item.name })}
								legendHidden
								name="direction.{item.id}"
								options={DIRECTIONS}
								value={item.direction}
								testIdPrefix="announces-{item.id}"
								onpick={(direction) =>
									(items.current = items.current.map((other) =>
										other.id === item.id
											? { ...other, direction: direction as AnnouncedChange }
											: other
									))}
							/>
						</div>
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

		<!-- One not named yet has no direction to choose above, so each is offered with it. -->
		<noscript>
			<input type="hidden" name="_subprocessor_noscript" value="1" />
			<select
				name="subprocessor_noscript"
				multiple
				size={Math.min(Math.max(options.length, 2), 8)}
				aria-label={m.admin_announced_subprocessors()}
				class="w-full rounded-lg border border-line-strong bg-panel px-2 py-1 text-base text-ink"
			>
				{#each named as item (item.id)}
					<option value={item.id} selected>{item.name}</option>
				{/each}
				{#each others as option (option.id)}
					<option value="{option.id}:added">
						{m.admin_update_announced_item_added({ name: option.name })}
					</option>
					<option value="{option.id}:removed">
						{m.admin_update_announced_item_removed({ name: option.name })}
					</option>
				{/each}
			</select>
		</noscript>

		<SearchToAdd
			bind:this={search}
			testId="announces"
			label={m.admin_update_announces_add()}
			searchLabel={m.admin_update_announces_search()}
			noMore={m.admin_update_announces_no_more()}
			options={others}
			texts={(option) => [option.name]}
			onadd={add}
		>
			{#snippet option(option)}<span class="text-ink">{option.name}</span>{/snippet}
		</SearchToAdd>
	{/if}
</div>
