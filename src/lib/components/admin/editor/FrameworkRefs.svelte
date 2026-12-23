<script lang="ts">
	import Plus from '@lucide/svelte/icons/plus';
	import X from '@lucide/svelte/icons/x';
	import { onMount, tick } from 'svelte';
	import { kept } from '#lib/admin/kept.svelte.ts';
	import Button from '#lib/components/ui/Button.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Select from '#lib/components/ui/Select.svelte';
	import { FRAMEWORK_NAMES, FRAMEWORKS, type Framework } from '#lib/content-types.ts';
	import { m } from '#lib/paraglide/messages.js';

	let {
		refs,
		max
	}: {
		refs: { framework: Framework; ref: string }[];
		max: number;
	} = $props();

	type Row = { key: number; framework: Framework; ref: string; added: boolean };
	let next = 0;
	const row = (framework: Framework, ref: string, added = false): Row => ({
		key: next++,
		framework,
		ref,
		added
	});

	// Always a blank row, or nothing could be added without JavaScript.
	const stored = $derived([
		...refs.map((item) => row(item.framework, item.ref)),
		row(FRAMEWORKS[0], '')
	]);
	const rows = kept(() => stored);
	let interactive = $state(false);
	onMount(() => (interactive = true));
	let root: HTMLElement;

	async function changed() {
		await tick();
		root.dispatchEvent(new Event('input', { bubbles: true }));
	}

	const edit = (key: number, change: Partial<Row>) =>
		(rows.current = rows.current.map((item) => (item.key === key ? { ...item, ...change } : item)));

	async function remove(key: number) {
		const left = rows.current.filter((item) => item.key !== key);
		rows.current = left.length > 0 ? left : [row(FRAMEWORKS[0], '', true)];
		await changed();
		Array.from(root.querySelectorAll<HTMLInputElement>('input[id^="ref-"]')).at(-1)?.focus();
	}

	async function add() {
		const added = row(FRAMEWORKS[0], '', true);
		rows.current = [...rows.current, added];
		await tick();
		document.getElementById(`ref-${added.key}`)?.focus();
	}

	// Named, a blank added row would count as an unsaved change.
	const named = (item: Row) => !item.added || item.ref.trim() !== '';
</script>

<div bind:this={root} class="grid gap-2">
	{#each rows.current as item, index (item.key)}
		<div class="flex flex-wrap items-center gap-2" data-ref>
			<Select
				name={named(item) ? 'framework' : undefined}
				value={item.framework}
				onchange={(event) => edit(item.key, { framework: event.currentTarget.value as Framework })}
				aria-label={m.admin_framework()}
				data-testid="answer-framework-{index}"
			>
				{#each FRAMEWORKS as framework (framework)}
					<option value={framework}>{FRAMEWORK_NAMES[framework]}</option>
				{/each}
			</Select>
			<Input
				id="ref-{item.key}"
				name={named(item) ? 'ref' : undefined}
				value={item.ref}
				oninput={(event) => edit(item.key, { ref: event.currentTarget.value })}
				aria-label={m.admin_answer_framework_ref()}
				placeholder={m.admin_placeholder_framework_ref()}
				class="w-40"
				data-testid="answer-framework-ref-{index}"
			/>
			{#if interactive && (item.ref !== '' || item.added)}
				<Button
					type="button"
					variant="ghost"
					size="sm"
					aria-label={m.admin_answer_framework_ref_remove({
						ref: item.ref || FRAMEWORK_NAMES[item.framework]
					})}
					data-testid="answer-framework-remove-{index}"
					onclick={() => remove(item.key)}
				>
					<X size={14} aria-hidden="true" />
				</Button>
			{/if}
		</div>
	{/each}
	{#if interactive && rows.current.length < max}
		<Button
			type="button"
			size="sm"
			variant="ghost"
			class="justify-self-start"
			data-testid="answer-framework-add"
			onclick={add}
		>
			<Plus size={14} aria-hidden="true" />
			{m.admin_answer_framework_ref_add()}
		</Button>
	{/if}
</div>
