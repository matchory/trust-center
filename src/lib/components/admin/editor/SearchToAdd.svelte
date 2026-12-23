<script lang="ts" generics="Option extends { id: string }">
	import Plus from '@lucide/svelte/icons/plus';
	import { tick, type Snippet } from 'svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import { m } from '#lib/paraglide/messages.js';

	let {
		testId,
		label,
		searchLabel,
		noMore,
		options,
		texts,
		onadd,
		option: content
	}: {
		testId: string;
		label: string;
		searchLabel: string;
		noMore: string;
		/** Those not chosen yet. */
		options: Option[];
		/** What the search looks in. */
		texts: (option: Option) => string[];
		onadd: (option: Option) => void;
		option: Snippet<[Option]>;
	} = $props();

	let open = $state(false);
	let query = $state('');
	const uid = $props.id();

	const needle = $derived(query.trim().toLocaleLowerCase());
	const matches = $derived(
		options.filter((option) =>
			texts(option).some((text) => text.toLocaleLowerCase().includes(needle))
		)
	);

	export const focus = () => document.getElementById(`${uid}-add`)?.focus();

	function shut() {
		open = false;
		query = '';
	}

	async function toggle() {
		open = !open;
		if (!open) return;
		await tick();
		document.getElementById(`${uid}-search`)?.focus();
	}

	function onkeydown(event: KeyboardEvent) {
		if (event.key !== 'Escape' || !open) return;
		event.preventDefault();
		shut();
		focus();
	}
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="grid gap-2" {onkeydown}>
	<Button
		type="button"
		size="sm"
		variant="ghost"
		class="justify-self-start"
		id="{uid}-add"
		data-testid="{testId}-add"
		aria-expanded={open}
		aria-controls="{uid}-panel"
		onclick={toggle}
	>
		<Plus size={14} aria-hidden="true" />
		{label}
	</Button>

	<div id="{uid}-panel" hidden={!open} class="grid gap-2">
		<Input
			id="{uid}-search"
			value={query}
			oninput={(event) => (query = event.currentTarget.value)}
			type="search"
			aria-label={searchLabel}
			placeholder={searchLabel}
		/>
		<ul class="grid max-h-60 gap-1 overflow-y-auto">
			{#each matches as option (option.id)}
				<li>
					<button
						type="button"
						data-testid="{testId}-option-{option.id}"
						class="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm hover:bg-panel-muted"
						onclick={() => {
							shut();
							onadd(option);
						}}
					>
						{@render content(option)}
					</button>
				</li>
			{:else}
				<li class="px-3 py-2 text-sm text-ink-muted" data-testid="{testId}-none-left">
					{needle ? m.admin_no_matches({ query: query.trim() }) : noMore}
				</li>
			{/each}
		</ul>
	</div>
</div>
