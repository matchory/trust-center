<script lang="ts" generics="Row extends { id: string }">
	import { enhance } from '$app/forms';
	import { onMount, tick } from 'svelte';
	import { GripVertical } from '@lucide/svelte';
	import { createTable } from '@tanstack/svelte-table';
	import { combine } from '@atlaskit/pragmatic-drag-and-drop/combine';
	import {
		draggable,
		dropTargetForElements
	} from '@atlaskit/pragmatic-drag-and-drop/element/adapter';
	import { guarded, submitGuard } from '#lib/admin/submit-guard.svelte.ts';
	import { moveBefore, moveBy } from '#lib/admin/reorder.ts';
	import {
		columnDefsFrom,
		TABLE_FEATURES,
		HIDE_BELOW,
		type AdminColumn
	} from '#lib/admin/table.ts';
	import RowMenu from '#lib/components/admin/RowMenu.svelte';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import { m } from '#lib/paraglide/messages.js';

	type Section = { id: string; title: string; rows: readonly Row[] };

	let {
		sections,
		columns,
		cell = null,
		name,
		action,
		sectionField,
		testIdPrefix = 'row',
		empty,
		refused = false,
		filterActive = false,
		query = ''
	}: {
		sections: readonly Section[];
		columns: readonly AdminColumn<NoInfer<Row>>[];
		cell?: import('svelte').Snippet<[Row, string]> | null;
		/** What the move announcement and the handle call a row. */
		name: (row: Row) => string;
		action: string;
		/**
		 * The input naming a section's parent, sent with its order. Absent for a
		 * list with no parent (one section, untitled), whose order is the whole list.
		 */
		sectionField?: string;
		testIdPrefix?: string;
		/**
		 * Rendered in place of the table when the list itself is empty. A filter
		 * that hides every row is not that: the table says so itself, so no
		 * list can claim it has no entries while its filter is what hid them.
		 */
		empty: import('svelte').Snippet;
		/** The server refused the last order as stale: says so, and the server's order is shown. */
		refused?: boolean;
		/**
		 * The caller passes rows already filtered. A section's order is only ever
		 * submitted whole, so a filtered section cannot be reordered: its ids
		 * would replace the group's order with a subset, which the operation
		 * refuses at best.
		 */
		filterActive?: boolean;
		/** The search the caller filtered by, named when it hides every row. */
		query?: string;
	} = $props();

	// Moves need JavaScript, so their controls render only once it runs: without
	// it the rows stand in the server's order and nothing on screen offers an
	// action that cannot happen. The columns themselves are always there, so
	// hydrating does not shift the table.
	let interactive = $state(false);
	onMount(() => (interactive = true));

	// The order a move put on screen, per section, until the server's answer
	// has been applied. Cleared then whatever the answer: on success the page's
	// data already carries the new order, on a refusal it carries the old one,
	// which is what must show.
	let pending = $state<Record<string, string[]>>({});

	let ordered = $derived(
		sections.map((section) => {
			const order = pending[section.id];
			if (!order) return section;
			const byId = new Map(section.rows.map((row) => [row.id, row]));
			return { ...section, rows: order.flatMap((id) => byId.get(id) ?? []) };
		})
	);

	let canMove = $derived(interactive && !filterActive && !submitGuard.busy);

	// TanStack owns the row model, as in `DataTable`, over every section's rows
	// in display order. No sorting state is ever set and sorting is off at the
	// table: the order on screen is the order that gets submitted, so a header
	// that re-sorted it would submit whatever the reader last clicked.
	let columnDefs = $derived(columnDefsFrom(columns, null));

	const table = createTable({
		features: TABLE_FEATURES,
		// Getters, as in `DataTable`: the table must read the current rune data.
		get columns() {
			return columnDefs;
		},
		get data() {
			return ordered.flatMap((section) => section.rows);
		},
		enableSorting: false,
		getRowId: (row) => row.id
	});

	let rowsOf = $derived.by(() => {
		const all = new Map(table.getRowModel().rows.map((row) => [row.id, row]));
		return ordered.map((section) => section.rows.flatMap((row) => all.get(row.id) ?? []));
	});

	let isEmpty = $derived(sections.every((section) => section.rows.length === 0));
	let columnSpan = $derived(columns.length + 2);

	let announcement = $state('');
	let over = $state<{ id: string; edge: 'top' | 'bottom' } | null>(null);

	// Registries, not state: nothing renders from them, they are only looked up
	// after a move.
	const forms: Record<string, HTMLFormElement> = {};
	const handles: Record<string, HTMLButtonElement> = {};

	const hintId = $props.id();

	const register = (sectionId: string) => (form: HTMLFormElement) => {
		forms[sectionId] = form;
		return () => {
			if (forms[sectionId] === form) delete forms[sectionId];
		};
	};

	// The handle a keyboard or menu move came from, to be focused again once the
	// answer is applied: SvelteKit's `applyAction` resets focus to the page after
	// a successful action, which would send a keyboard user back to the top after
	// every step. A drag leaves focus where the pointer put it.
	let refocus: string | null = null;

	function submitFor(sectionId: string) {
		return guarded(() => async ({ result, update }) => {
			// The announcement said where the row landed; a refused or failed
			// save means it did not, and the refusal notice says so instead.
			if (result.type !== 'success') announcement = '';
			try {
				await update();
			} finally {
				delete pending[sectionId];
				await tick();
				if (refocus) handles[refocus]?.focus();
				refocus = null;
			}
		});
	}

	async function apply(sectionId: string, id: string, next: string[], keepFocus: boolean) {
		const section = ordered.find((candidate) => candidate.id === sectionId);
		const row = section?.rows.find((candidate) => candidate.id === id);
		if (!section || !row || !canMove) return;
		if (next.every((other, index) => other === section.rows[index]?.id)) return;

		pending[sectionId] = next;
		refocus = keepFocus ? id : null;
		announcement = m.admin_reorder_moved({
			name: name(row),
			position: next.indexOf(id) + 1,
			count: next.length
		});

		// The hidden inputs are rendered from the new order, so the submit waits
		// for them. The handle is focused again afterwards: a keyed move takes the
		// row out of the document and puts it back, which drops focus.
		await tick();
		if (keepFocus) handles[id]?.focus();
		forms[sectionId]?.requestSubmit();
	}

	const idsOf = (sectionId: string) =>
		ordered.find((section) => section.id === sectionId)?.rows.map((row) => row.id) ?? [];

	function step(sectionId: string, id: string, delta: -1 | 1) {
		return apply(sectionId, id, moveBy(idsOf(sectionId), id, delta), true);
	}

	function onHandleKey(event: KeyboardEvent, sectionId: string, id: string) {
		if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
		event.preventDefault();
		step(sectionId, id, event.key === 'ArrowUp' ? -1 : 1);
	}

	function fromMenu(event: MouseEvent, sectionId: string, id: string, delta: -1 | 1) {
		(event.currentTarget as HTMLElement).closest<HTMLElement>('[popover]')?.hidePopover();
		step(sectionId, id, delta);
	}

	// A drop puts the dragged row where the target row was: below it when the
	// drag came from above, above it when it came from below. Which edge the
	// indicator draws on follows from the same comparison.
	function edgeFor(sectionId: string, sourceId: string, targetId: string): 'top' | 'bottom' {
		const ids = idsOf(sectionId);
		return ids.indexOf(sourceId) < ids.indexOf(targetId) ? 'bottom' : 'top';
	}

	function dropped(sectionId: string, sourceId: string, targetId: string) {
		const ids = idsOf(sectionId);
		const beforeId =
			edgeFor(sectionId, sourceId, targetId) === 'bottom'
				? (ids[ids.indexOf(targetId) + 1] ?? null)
				: targetId;
		return apply(sectionId, sourceId, moveBefore(ids, sourceId, beforeId), false);
	}

	// One attachment per handle: the row is what moves and what is dropped on,
	// the handle is the only place a drag starts. A drop is accepted only from
	// a row of the same section, because the parent is changed in the editor,
	// not by dragging (spec, "Order is scoped to the parent").
	const dnd = (sectionId: string, id: string) => (handle: HTMLButtonElement) => {
		const row = handle.closest('tr')!;
		handles[id] = handle;
		const sameSection = (data: Record<string, unknown>) =>
			data.section === sectionId && data.id !== id;

		const cleanup = combine(
			draggable({
				element: row,
				dragHandle: handle,
				canDrag: () => canMove,
				getInitialData: () => ({ section: sectionId, id })
			}),
			dropTargetForElements({
				element: row,
				canDrop: ({ source }) => sameSection(source.data),
				onDragEnter: ({ source }) => {
					over = { id, edge: edgeFor(sectionId, String(source.data.id), id) };
				},
				onDragLeave: () => {
					if (over?.id === id) over = null;
				},
				onDrop: ({ source }) => {
					over = null;
					dropped(sectionId, String(source.data.id), id);
				}
			})
		);

		return () => {
			cleanup();
			if (handles[id] === handle) delete handles[id];
		};
	};

	// Where a drop would land, drawn on the cells: a border on a `<tr>` does not
	// render in a collapsed table. Static strings, because Tailwind cannot see a
	// class assembled at runtime.
	const EDGE = {
		top: '[&>td]:border-t-2 [&>td]:border-t-accent',
		bottom: '[&>td]:border-b-2 [&>td]:border-b-accent'
	};

	// The menu's two moves. Labels are functions so they resolve in the locale
	// being rendered, not the one the module was loaded in.
	const MOVES = [
		{ delta: -1, testId: 'move-up', label: () => m.admin_move_up(), keys: '⌥↑' },
		{ delta: 1, testId: 'move-down', label: () => m.admin_move_down(), keys: '⌥↓' }
	] as const;
</script>

{#if isEmpty && filterActive}
	<!-- Filtered to nothing: by the search, named, or by a segment alone. -->
	<EmptyState
		data-testid="{testIdPrefix}-no-matches"
		message={query.trim() ? m.admin_no_matches({ query: query.trim() }) : m.admin_view_empty()}
	/>
{:else if isEmpty}
	{@render empty()}
{:else}
	{#if refused}
		<p
			role="alert"
			data-testid="reorder-refused"
			class="mb-3 rounded-lg border border-line bg-panel-muted px-3 py-2 text-sm text-ink"
		>
			{m.admin_reorder_refused()}
		</p>
	{/if}

	<p id={hintId} class="pb-3 text-sm text-ink-muted">
		{filterActive ? m.admin_reorder_filtered() : m.admin_reorder_hint()}
	</p>

	<!-- `relative`, so the visually hidden labels (absolutely positioned) are
	     placed and clipped in the scroller rather than hanging off the page's
	     right edge, which made the whole document scroll sideways on a phone. -->
	<div class="relative overflow-x-auto rounded-xl border border-line bg-panel">
		<table class="w-full text-left text-sm">
			<thead class="bg-panel-muted">
				<tr>
					<th class="w-8 px-2 py-2.5"><span class="sr-only">{m.admin_reorder_hint()}</span></th>
					{#each columns as column (column.key)}
						<th
							class="px-4 py-2.5 text-sm font-medium text-ink-muted
								{column.hideBelow ? HIDE_BELOW[column.hideBelow] : ''}"
						>
							{column.header}
						</th>
					{/each}
					<th class="px-4 py-2.5"><span class="sr-only">{m.admin_row_actions_header()}</span></th>
				</tr>
			</thead>
			{#each ordered as section, sectionIndex (section.id)}
				{@const rows = rowsOf[sectionIndex] ?? []}
				<tbody data-testid="{testIdPrefix}-section-{section.id}">
					{#if section.title}
						<tr class="border-t border-line">
							<th
								colspan={columnSpan}
								scope="colgroup"
								class="bg-panel-muted/40 px-4 py-2 text-sm font-medium text-ink"
							>
								{section.title}
							</th>
						</tr>
					{/if}
					{#each rows as row, index (row.id)}
						<tr
							data-testid="{testIdPrefix}-{row.id}"
							class="border-t border-line hover:bg-panel-muted/60
								{over?.id === row.id ? EDGE[over.edge] : ''}"
						>
							<td class="px-2 py-3 align-middle">
								{#if interactive}
									<button
										type="button"
										data-testid="{testIdPrefix}-handle-{row.id}"
										disabled={filterActive}
										aria-describedby={hintId}
										aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
										onkeydown={(event) => onHandleKey(event, section.id, row.id)}
										{@attach dnd(section.id, row.id)}
										class="inline-grid size-6 cursor-grab place-items-center rounded text-ink-muted
											hover:text-ink disabled:cursor-not-allowed disabled:opacity-40"
									>
										<GripVertical size={14} aria-hidden="true" />
										<span class="sr-only">{name(row.original)}</span>
									</button>
								{/if}
							</td>
							{#each columns as column (column.key)}
								<td
									class="px-4 py-3 align-middle text-ink
										{column.hideBelow ? HIDE_BELOW[column.hideBelow] : ''}"
								>
									{#if column.cell}{@render column.cell(row.original)}
									{:else if cell}{@render cell(row.original, column.key)}{/if}
								</td>
							{/each}
							<td class="px-4 py-3 text-right align-middle whitespace-nowrap">
								{#if interactive}
									<RowMenu testId="{testIdPrefix}-menu-{row.id}">
										{#each MOVES as item (item.testId)}
											<button
												type="button"
												data-testid={item.testId}
												disabled={filterActive || !rows[index + item.delta]}
												onclick={(event) => fromMenu(event, section.id, row.id, item.delta)}
												class="flex w-full cursor-pointer items-center justify-between gap-4
													disabled:cursor-not-allowed disabled:opacity-40"
											>
												{item.label()}
												<kbd aria-hidden="true" class="text-xs text-ink-muted">{item.keys}</kbd>
											</button>
										{/each}
									</RowMenu>
								{/if}
							</td>
						</tr>
					{/each}
				</tbody>
			{/each}
		</table>
	</div>

	<!-- A live region outside the table, so a screen reader hears where a row
	     landed whichever way it was moved. -->
	<p aria-live="polite" class="sr-only">{announcement}</p>

	<!-- One form per section, carrying its whole order: the operation takes the
	     parent and every id under it, never a single move. Native POSTs, enhanced
	     like every console form so the page's data reloads after; submitted by a
	     move, never by a button. -->
	{#each ordered as section (section.id)}
		<form method="POST" {action} use:enhance={submitFor(section.id)} {@attach register(section.id)}>
			{#if sectionField}<input type="hidden" name={sectionField} value={section.id} />{/if}
			{#each section.rows as row (row.id)}
				<input type="hidden" name="id" value={row.id} />
			{/each}
		</form>
	{/each}
{/if}
