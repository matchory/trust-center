<script lang="ts">
	import { Plus, X } from '@lucide/svelte';
	import { onMount, tick } from 'svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Select from '#lib/components/ui/Select.svelte';
	import { FRAMEWORK_NAMES, FRAMEWORKS, type Framework } from '#lib/content-types.ts';
	import { m } from '#lib/paraglide/messages.js';

	/**
	 * The framework questions an answer covers, one row each: the framework
	 * and the question's number, posted as `framework` and `ref` repeated and
	 * paired by position (`answers.set_framework_refs` takes the complete set).
	 * A row left blank is no mapping, so the server's HTML ends in one blank
	 * row, which is how a mapping is added without JavaScript. With it, a row is
	 * removed by its button and more are added by "add": a row added and still
	 * blank has no names, so it is never a change the save bar counts.
	 */
	let {
		refs,
		max
	}: {
		refs: { framework: Framework; ref: string }[];
		/** The most mappings the operation keeps. */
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

	const seed = (from: typeof refs) => [
		...from.map((item) => row(item.framework, item.ref)),
		row(FRAMEWORKS[0], '')
	];
	// svelte-ignore state_referenced_locally
	// Seeded from the loaded mappings. The editor's discard remounts this
	// component; a save reloads them as stored (a number typed in lower case is
	// kept upper case), so the rows are drawn from them again.
	let rows = $state<Row[]>(seed(refs));
	// svelte-ignore state_referenced_locally
	let loaded = refs;
	$effect.pre(() => {
		if (refs === loaded) return;
		loaded = refs;
		rows = seed(refs);
	});
	let interactive = $state(false);
	onMount(() => (interactive = true));
	let root: HTMLElement;

	// A change made by script fires no `input` event of its own, and the save
	// bar learns of changes only from one bubbling up to the document.
	async function changed() {
		await tick();
		root.dispatchEvent(new Event('input', { bubbles: true }));
	}

	async function remove(key: number) {
		rows = rows.filter((item) => item.key !== key);
		if (rows.length === 0) rows = [row(FRAMEWORKS[0], '', true)];
		await changed();
		// The last row's number field: the button pressed is gone.
		Array.from(root.querySelectorAll<HTMLInputElement>('input[id^="ref-"]')).at(-1)?.focus();
	}

	async function add() {
		const added = row(FRAMEWORKS[0], '', true);
		rows = [...rows, added];
		await tick();
		document.getElementById(`ref-${added.key}`)?.focus();
	}

	// A blank row the person added is no input yet: named, it would be a
	// change in the save bar for a row that maps nothing.
	const named = (item: Row) => !item.added || item.ref.trim() !== '';
</script>

<div bind:this={root} class="grid gap-2">
	{#each rows as item, index (item.key)}
		<div class="flex flex-wrap items-center gap-2" data-ref>
			<Select
				name={named(item) ? 'framework' : undefined}
				value={item.framework}
				onchange={(event) =>
					(item.framework = (event.currentTarget as HTMLSelectElement).value as Framework)}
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
				oninput={(event) => (item.ref = event.currentTarget.value)}
				aria-label={m.admin_answer_framework_ref()}
				placeholder={m.admin_placeholder_framework_ref()}
				class="w-40"
				data-testid="answer-framework-ref-{index}"
			/>
			<!-- Not on the blank row the server drew: removing it would take a named
			     input away, a change in the save bar for a row that mapped nothing. -->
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
	{#if interactive && rows.length < max}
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
