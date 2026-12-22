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
	import { reworded } from '#lib/admin/announcer.svelte.ts';
	import { guarded, submitGuard } from '#lib/admin/submit-guard.svelte.ts';
	import { moveBefore, moveBy } from '#lib/admin/reorder.ts';
	import {
		columnDefsFrom,
		TABLE_FEATURES,
		HIDE_BELOW,
		STACKED,
		type AdminColumn
	} from '#lib/admin/table.ts';
	import RowMenu from '#lib/components/admin/RowMenu.svelte';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import { m } from '#lib/paraglide/messages.js';

	/** `name` is what a move announcement calls the section, where the title carries more (a count). */
	type Section = { id: string; title: string; name?: string; rows: readonly Row[] };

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
		query = '',
		linked = null,
		menu = null,
		dragGroup = null,
		foreign = null,
		hidden = [],
		expectedField = null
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
		/**
		 * Sections that are one list split in parts, where moving a row from one
		 * to another is the point (spec "Sectioned lists for what the home page
		 * shows"): one form posts every section, each under its own input, so a
		 * move between two is one call. A row may then be dragged into another
		 * section, moved across the boundary with ⌥↑ / ⌥↓, or sent there from
		 * its menu; an empty section is still a place to drop one. A section
		 * with a capacity refuses a row past it and says why.
		 */
		linked?: {
			/** The input each section's ids are posted under. */
			fields: Record<string, string>;
			/** The most rows a section holds. */
			capacity?: Record<string, number>;
			/** Said when a move would put a row past a section's capacity. */
			full: (sectionId: string) => string;
			/** The row menu's move into another section, by that section. */
			moveInto: Record<string, () => string>;
			/** Said inside a section with no rows, which is still a drop target. */
			emptySection: Record<string, () => string>;
		} | null;
		/**
		 * Inputs every form of the table posts besides the order: what the page
		 * loaded, for an operation to refuse a move made from a stale tab.
		 */
		hidden?: readonly { name: string; value: string }[];
		/**
		 * Posts each section's order as the page loaded it, under this name
		 * (`expectedOrder`; linked sections under `<name>.<field>`), so an order
		 * moved by somebody else since then is refused as stale rather than
		 * overwritten by a tab that never showed it.
		 */
		expectedField?: string | null;
		/** More items for a row's menu, after the moves: actions the list owns, such as pinning. */
		menu?: import('svelte').Snippet<[Row, string]> | null;
		/**
		 * A name shared with another table on the page, so a row can be dragged
		 * from one to the other (the documents list's pinned section and its
		 * categories). Rows carry it; only a table with `foreign` takes them.
		 */
		dragGroup?: string | null;
		/**
		 * What a row dragged in from the other table of `dragGroup` does here.
		 * The table neither moves nor posts it: it asks `accepts` while the row
		 * is over it (drawing a full target as refused), and hands the drop to
		 * `drop`, with the row it would land before. With `empty`, every
		 * section is drawn even with no rows, as a place to drop one.
		 */
		foreign?: {
			accepts: (id: string) => 'yes' | 'full' | 'no';
			/** Said when a drop is refused for lack of room. */
			full: () => string;
			drop: (id: string, sectionId: string, beforeId: string | null) => void;
			/** Said inside a section with no rows. */
			empty?: () => string;
		} | null;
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

	// Looked up across every section: in linked ones a row moves between them,
	// and its new section's own rows do not hold it yet.
	let ordered = $derived.by(() => {
		const byId = new Map(sections.flatMap((section) => section.rows).map((row) => [row.id, row]));
		return sections.map((section) => {
			const order = pending[section.id];
			if (!order) return section;
			return { ...section, rows: order.flatMap((id) => byId.get(id) ?? []) };
		});
	});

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

	// A section that takes rows from another table is a place even while
	// empty, so it is drawn rather than replaced by the empty state.
	let isEmpty = $derived(!foreign?.empty && sections.every((section) => section.rows.length === 0));
	let columnSpan = $derived(columns.length + 2);

	let announcement = $state('');

	let over = $state<{ id: string; edge: 'top' | 'bottom'; refused?: boolean } | null>(null);

	// A move a full section refused: said where everyone sees it, since a drop
	// that does nothing would otherwise look like one the page missed.
	let fullNotice = $state('');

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

	// Linked sections share one form, registered under this key.
	const ALL = '*';

	// Which form's order is on its way to the server. Set only where the guard
	// has let the submit go, so it cannot outlive one that sent nothing.
	let posting: string | null = null;

	// What was said of the last move taken back.
	let takenBack = '';

	function submitFor(formKey: string) {
		return guarded(() => {
			posting = formKey;
			return async ({ result, update }) => {
				// The announcement said where the row landed; a refused or failed
				// save means it did not, and the refusal notice says so instead. Only
				// that one: another move taken back meanwhile is still so.
				if (result.type !== 'success' && announcement !== takenBack) announcement = '';
				try {
					// A failure reloads the page's data too, which it does not by itself:
					// the order on screen may be one the server has moved past (a stale
					// tab), and the refusal has to stand beside the order as it is. Part
					// of the submit, so every refusal reloads once, a repeated one too,
					// and no move can start from the old order meanwhile.
					await update({ refreshAll: true });
				} finally {
					posting = null;
					if (formKey === ALL) pending = {};
					else delete pending[formKey];
					await tick();
					if (refocus) handles[refocus]?.focus();
					refocus = null;
				}
			};
		});
	}

	/** The section holding `id` in an order, and its place there. */
	function placeIn(order: Record<string, string[]>, id: string) {
		for (const [sectionId, ids] of Object.entries(order)) {
			const index = ids.indexOf(id);
			if (index !== -1) return { sectionId, index, count: ids.length };
		}
		return null;
	}

	/**
	 * Puts `next` on screen and submits it: one section's new order, or, for
	 * linked sections, every section's. A move that would put a row past a
	 * section's capacity is refused here and said, before anything is posted;
	 * the operation counts again, and its refusal is the one that holds.
	 */
	async function apply(next: Record<string, string[]>, id: string, keepFocus: boolean) {
		const row = ordered.flatMap((section) => section.rows).find((candidate) => candidate.id === id);
		if (!row || !canMove) return;
		const unchanged = Object.entries(next).every(([sectionId, ids]) => {
			const now = idsOf(sectionId);
			return ids.length === now.length && ids.every((other, index) => other === now[index]);
		});
		if (unchanged) return;

		const overfull = Object.entries(next).find(
			([sectionId, ids]) => ids.length > (linked?.capacity?.[sectionId] ?? Infinity)
		);
		if (overfull && linked) {
			fullNotice = linked.full(overfull[0]);
			announcement = reworded(announcement, fullNotice);
			return;
		}
		fullNotice = '';

		for (const [sectionId, ids] of Object.entries(next)) pending[sectionId] = ids;
		refocus = keepFocus ? id : null;
		const place = placeIn(next, id)!;
		announcement = m.admin_reorder_moved({
			name: name(row),
			position: place.index + 1,
			count: place.count
		});
		const section = ordered.find((candidate) => candidate.id === place.sectionId);
		if (linked && section?.title && !idsOf(place.sectionId).includes(id)) {
			announcement = m.admin_reorder_moved_into({
				name: name(row),
				section: section.name ?? section.title,
				position: place.index + 1,
				count: place.count
			});
		}

		// The hidden inputs are rendered from the new order, so the submit waits
		// for them. The handle is focused again afterwards: a keyed move takes the
		// row out of the document and puts it back, which drops focus.
		await tick();
		if (keepFocus) handles[id]?.focus();
		const formKey = linked ? ALL : place.sectionId;
		if (!submitGuard.busy) forms[formKey]?.requestSubmit();
		// Now under way with this move in it, unless another submit took the
		// page's one turn since the move was allowed, or nothing was sent at all.
		// Nothing would then clear the move: the row would stand in an order
		// nobody saved, so it is taken back, and that is said.
		if (posting === formKey) return;
		for (const sectionId of Object.keys(next)) delete pending[sectionId];
		takenBack = reworded(announcement, m.admin_reorder_taken_back({ name: name(row) }));
		announcement = takenBack;
		// Putting the row back drops focus as moving it did.
		await tick();
		if (keepFocus) handles[id]?.focus();
	}

	/** Every section's order as it stands, to change one or two of. */
	const orderNow = () =>
		Object.fromEntries(ordered.map((section) => [section.id, section.rows.map((row) => row.id)]));

	const idsOf = (sectionId: string) =>
		ordered.find((section) => section.id === sectionId)?.rows.map((row) => row.id) ?? [];

	/**
	 * One step up or down. In linked sections the first row of a section moves
	 * up into the end of the one above, and the last row down into the start
	 * of the one below: the sections are one list, and the boundary is a step.
	 */
	function step(sectionId: string, id: string, delta: -1 | 1) {
		const ids = idsOf(sectionId);
		const index = ids.indexOf(id);
		const neighbour = ordered[ordered.findIndex((section) => section.id === sectionId) + delta];
		const crosses = linked && neighbour && (index + delta < 0 || index + delta >= ids.length);
		if (!crosses) {
			return apply({ [sectionId]: moveBy(ids, id, delta) }, id, true);
		}
		const there = idsOf(neighbour.id);
		return apply(
			{
				...orderNow(),
				[sectionId]: ids.filter((other) => other !== id),
				[neighbour.id]: delta < 0 ? [...there, id] : [id, ...there]
			},
			id,
			true
		);
	}

	/** From the row menu: to the end of another linked section. */
	function moveInto(event: MouseEvent, sectionId: string, id: string, targetId: string) {
		(event.currentTarget as HTMLElement).closest<HTMLElement>('[popover]')?.hidePopover();
		return apply(
			{
				...orderNow(),
				[sectionId]: idsOf(sectionId).filter((other) => other !== id),
				[targetId]: [...idsOf(targetId), id]
			},
			id,
			true
		);
	}

	/** Whether a step from this row goes anywhere: within its section, or across in linked ones. */
	function canStep(sectionIndex: number, index: number, delta: -1 | 1) {
		const rows = ordered[sectionIndex]?.rows ?? [];
		if (rows[index + delta]) return true;
		return !!linked && !!ordered[sectionIndex + delta];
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
	// indicator draws on follows from the same comparison. From another linked
	// section there is no "from above", so the pointer's half of the row decides.
	function edgeFor(
		sectionId: string,
		sourceId: string,
		targetId: string,
		pointer: { y: number; row: HTMLElement } | null
	): 'top' | 'bottom' {
		const ids = idsOf(sectionId);
		if (!ids.includes(sourceId) && pointer) {
			const box = pointer.row.getBoundingClientRect();
			return pointer.y > box.top + box.height / 2 ? 'bottom' : 'top';
		}
		return ids.indexOf(sourceId) < ids.indexOf(targetId) ? 'bottom' : 'top';
	}

	function dropped(sectionId: string, sourceId: string, targetId: string, edge: 'top' | 'bottom') {
		const from = placeIn(orderNow(), sourceId);
		if (!from) return;
		const ids = idsOf(sectionId);
		const beforeId = edge === 'bottom' ? (ids[ids.indexOf(targetId) + 1] ?? null) : targetId;
		if (from.sectionId === sectionId) {
			return apply({ [sectionId]: moveBefore(ids, sourceId, beforeId) }, sourceId, false);
		}
		const into = [...ids];
		into.splice(beforeId === null ? into.length : into.indexOf(beforeId), 0, sourceId);
		return apply(
			{
				...orderNow(),
				[from.sectionId]: idsOf(from.sectionId).filter((other) => other !== sourceId),
				[sectionId]: into
			},
			sourceId,
			false
		);
	}

	/** A move from elsewhere into a section that has no room: drawn as refused, said on drop. */
	const wouldOverfill = (sectionId: string, sourceId: string) =>
		!idsOf(sectionId).includes(sourceId) &&
		idsOf(sectionId).length >= (linked?.capacity?.[sectionId] ?? Infinity);

	// One attachment per handle: the row is what moves and what is dropped on,
	// the handle is the only place a drag starts. A drop is accepted only from
	// a row of the same section, because the parent is changed in the editor,
	// not by dragging (spec, "Order is scoped to the parent"); linked sections
	// accept a row from each other, as one list.
	const dnd = (sectionId: string, id: string) => (handle: HTMLButtonElement) => {
		const row = handle.closest('tr')!;
		handles[id] = handle;
		const accepts = (data: Record<string, unknown>) =>
			(data.table === hintId && data.id !== id && (!!linked || data.section === sectionId)) ||
			isForeign(data);
		const mark = (source: string, y: number, data: Record<string, unknown>) => {
			over = {
				id,
				edge: edgeFor(sectionId, source, id, { y, row }),
				refused: isForeign(data)
					? foreign!.accepts(source) === 'full'
					: wouldOverfill(sectionId, source)
			};
		};

		const cleanup = combine(
			draggable({
				element: row,
				dragHandle: handle,
				canDrag: () => canMove,
				getInitialData: () => ({ table: hintId, group: dragGroup, section: sectionId, id })
			}),
			dropTargetForElements({
				element: row,
				canDrop: ({ source }) => accepts(source.data),
				onDragEnter: ({ source, location }) =>
					mark(String(source.data.id), location.current.input.clientY, source.data),
				onDrag: ({ source, location }) =>
					mark(String(source.data.id), location.current.input.clientY, source.data),
				onDragLeave: () => {
					if (over?.id === id) over = null;
				},
				onDrop: ({ source, location }) => {
					const sourceId = String(source.data.id);
					const edge = edgeFor(sectionId, sourceId, id, {
						y: location.current.input.clientY,
						row
					});
					over = null;
					if (isForeign(source.data)) {
						const ids = idsOf(sectionId);
						const beforeId = edge === 'bottom' ? (ids[ids.indexOf(id) + 1] ?? null) : id;
						return foreignDrop(sourceId, sectionId, beforeId);
					}
					dropped(sectionId, sourceId, id, edge);
				}
			})
		);

		return () => {
			cleanup();
			if (handles[id] === handle) delete handles[id];
		};
	};

	/** A row from the other table of `dragGroup` that this one takes at all. */
	function isForeign(data: Record<string, unknown>) {
		return (
			!!foreign &&
			!!dragGroup &&
			data.group === dragGroup &&
			data.table !== hintId &&
			foreign.accepts(String(data.id)) !== 'no'
		);
	}

	/** A drop from the other table: refused here when full, handed to the page otherwise. */
	function foreignDrop(id: string, sectionId: string, beforeId: string | null) {
		if (foreign!.accepts(id) === 'full') {
			fullNotice = foreign!.full();
			announcement = reworded(announcement, fullNotice);
			return;
		}
		fullNotice = '';
		foreign!.drop(id, sectionId, beforeId);
	}

	// An empty linked section, or one taking rows from another table: one row
	// that takes a drop, appended.
	const emptyTarget = (sectionId: string) => (cell: HTMLTableRowElement) =>
		dropTargetForElements({
			element: cell,
			canDrop: ({ source }) => (!!linked && source.data.table === hintId) || isForeign(source.data),
			onDragEnter: ({ source }) => {
				over = {
					id: `empty-${sectionId}`,
					edge: 'top',
					refused: isForeign(source.data)
						? foreign!.accepts(String(source.data.id)) === 'full'
						: wouldOverfill(sectionId, String(source.data.id))
				};
			},
			onDragLeave: () => {
				if (over?.id === `empty-${sectionId}`) over = null;
			},
			onDrop: ({ source }) => {
				over = null;
				const sourceId = String(source.data.id);
				if (isForeign(source.data)) return foreignDrop(sourceId, sectionId, null);
				const from = placeIn(orderNow(), sourceId);
				if (!from || from.sectionId === sectionId) return;
				apply(
					{
						...orderNow(),
						[from.sectionId]: idsOf(from.sectionId).filter((other) => other !== sourceId),
						[sectionId]: [sourceId]
					},
					sourceId,
					false
				);
			}
		});

	// Where a drop would land, drawn on the cells: a border on a `<tr>` does not
	// render in a collapsed table. Stacked (`STACKED`), the row is a grid, whose
	// own border does. Static strings, because Tailwind cannot see a
	// class assembled at runtime.
	const EDGE = {
		top: 'sm:[&>td]:border-t-2 sm:[&>td]:border-t-accent max-sm:border-t-2 max-sm:border-t-accent',
		bottom:
			'sm:[&>td]:border-b-2 sm:[&>td]:border-b-accent max-sm:border-b-2 max-sm:border-b-accent'
	};
	// A drop the section has no room for: the same line, in the danger colour.
	const REFUSED_EDGE = {
		top: 'sm:[&>td]:border-t-2 sm:[&>td]:border-t-danger max-sm:border-t-2 max-sm:border-t-danger',
		bottom:
			'sm:[&>td]:border-b-2 sm:[&>td]:border-b-danger max-sm:border-b-2 max-sm:border-b-danger'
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
	{#if fullNotice}
		<p
			role="alert"
			data-testid="{testIdPrefix}-full"
			class="mb-3 rounded-lg border border-line bg-panel-muted px-3 py-2 text-sm text-ink"
		>
			{fullNotice}
		</p>
	{/if}

	<p id={hintId} class="pb-3 text-sm text-ink-muted">
		{filterActive ? m.admin_reorder_filtered() : m.admin_reorder_hint()}
	</p>

	<!-- `relative`, so the visually hidden labels (absolutely positioned) are
	     placed and clipped in the scroller rather than hanging off the page's
	     right edge, which made the whole document scroll sideways on a phone. -->
	<div class="relative overflow-x-auto rounded-xl border border-line bg-panel">
		<table class="w-full text-left text-sm {STACKED.block}">
			<thead class="bg-panel-muted {STACKED.head}">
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
				<tbody data-testid="{testIdPrefix}-section-{section.id}" class={STACKED.block}>
					{#if section.title}
						<tr class="border-t border-line {STACKED.block}">
							<th
								colspan={columnSpan}
								scope="colgroup"
								class="bg-panel-muted/40 px-4 py-2 text-sm font-medium text-ink {STACKED.block}"
							>
								{section.title}
							</th>
						</tr>
					{/if}
					<!-- Not while a filter is on: an empty section then says nothing
					     about the list, only about the filter. -->
					{#if (linked || foreign?.empty) && rows.length === 0 && !filterActive}
						<tr
							data-testid="{testIdPrefix}-section-{section.id}-empty"
							class="border-t border-line {STACKED.block}
								{over?.id === `empty-${section.id}` ? (over.refused ? REFUSED_EDGE.top : EDGE.top) : ''}"
							{@attach interactive ? emptyTarget(section.id) : undefined}
						>
							<td colspan={columnSpan} class="px-4 py-4 text-sm text-ink-muted {STACKED.block}">
								{linked?.emptySection[section.id]?.() ?? foreign?.empty?.() ?? ''}
							</td>
						</tr>
					{/if}
					{#each rows as row, index (row.id)}
						<tr
							data-testid="{testIdPrefix}-{row.id}"
							class="border-t border-line hover:bg-panel-muted/60 {STACKED.row}
								{over?.id === row.id ? (over.refused ? REFUSED_EDGE : EDGE)[over.edge] : ''}"
						>
							<td class="px-2 py-3 align-middle {STACKED.lead}">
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
							{#each columns as column, columnIndex (column.key)}
								<td
									data-label={(columnIndex > 0 && column.header) || undefined}
									class="px-4 py-3 align-middle text-ink
										{columnIndex === 0 ? STACKED.first : STACKED.rest}
										{column.hideBelow ? HIDE_BELOW[column.hideBelow] : ''}"
								>
									{#if column.cell}{@render column.cell(row.original)}
									{:else if cell}{@render cell(row.original, column.key)}{/if}
								</td>
							{/each}
							<td class="px-4 py-3 text-right align-middle whitespace-nowrap {STACKED.menu}">
								{#if interactive}
									<RowMenu testId="{testIdPrefix}-menu-{row.id}">
										{#each MOVES as item (item.testId)}
											<button
												type="button"
												data-testid={item.testId}
												disabled={filterActive || !canStep(sectionIndex, index, item.delta)}
												onclick={(event) => fromMenu(event, section.id, row.id, item.delta)}
												class="flex w-full cursor-pointer items-center justify-between gap-4
													disabled:cursor-not-allowed disabled:opacity-40"
											>
												{item.label()}
												<kbd aria-hidden="true" class="text-xs text-ink-muted">{item.keys}</kbd>
											</button>
										{/each}
										{#if linked}
											{#each ordered as target (target.id)}
												{#if target.id !== section.id}
													{@const full = wouldOverfill(target.id, row.id)}
													{@const reasonId = `${hintId}-full-${row.id}-${target.id}`}
													<!-- Full, the move is off and says why where it is offered;
													     the reason describes the button for a screen reader. -->
													<button
														type="button"
														data-testid="move-into-{target.id}"
														disabled={filterActive || full}
														aria-describedby={full ? reasonId : undefined}
														onclick={(event) => moveInto(event, section.id, row.id, target.id)}
														class="grid w-full cursor-pointer gap-0.5 text-left
															disabled:cursor-not-allowed"
													>
														<span class={filterActive || full ? 'opacity-40' : ''}>
															{linked.moveInto[target.id]?.() ?? target.title}
														</span>
														{#if full}
															<span
																id={reasonId}
																data-testid="move-into-{target.id}-full"
																class="max-w-64 text-xs text-ink-muted"
															>
																{linked.full(target.id)}
															</span>
														{/if}
													</button>
												{/if}
											{/each}
										{/if}
										{#if menu}{@render menu(row.original, section.id)}{/if}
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
	<p aria-live="polite" class="sr-only" data-testid="{testIdPrefix}-announcement">
		{announcement}
	</p>

	<!-- One form per section, carrying its whole order: the operation takes the
	     parent and every id under it, never a single move. Native POSTs, enhanced
	     like every console form so the page's data reloads after; submitted by a
	     move, never by a button. -->
	{#if linked}
		<!-- Linked sections: one form, every section under its own input, so a
		     move between two is one call and one order. -->
		<form method="POST" {action} use:enhance={submitFor(ALL)} {@attach register(ALL)}>
			{#each hidden as input, index (index)}
				<input type="hidden" name={input.name} value={input.value} />
			{/each}
			{#if expectedField}
				{#each sections as section (section.id)}
					{#each section.rows as row (row.id)}
						<input
							type="hidden"
							name="{expectedField}.{linked.fields[section.id]}"
							value={row.id}
						/>
					{/each}
				{/each}
			{/if}
			{#each ordered as section (section.id)}
				{#each section.rows as row (row.id)}
					<input type="hidden" name={linked.fields[section.id]} value={row.id} />
				{/each}
			{/each}
		</form>
	{:else}
		{#each ordered as section (section.id)}
			<form
				method="POST"
				{action}
				use:enhance={submitFor(section.id)}
				{@attach register(section.id)}
			>
				{#if sectionField}<input type="hidden" name={sectionField} value={section.id} />{/if}
				{#each hidden as input, index (index)}
					<input type="hidden" name={input.name} value={input.value} />
				{/each}
				{#if expectedField}
					<!-- The section as the page loaded it, not as a move left it. -->
					{#each sections.find((loaded) => loaded.id === section.id)?.rows ?? [] as row (row.id)}
						<input type="hidden" name={expectedField} value={row.id} />
					{/each}
				{/if}
				{#each section.rows as row (row.id)}
					<input type="hidden" name="id" value={row.id} />
				{/each}
			</form>
		{/each}
	{/if}
{/if}
