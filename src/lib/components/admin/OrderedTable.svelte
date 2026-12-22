<script lang="ts" generics="Row extends { id: string }">
	import { enhance } from '$app/forms';
	import { onMount, tick } from 'svelte';
	import { GripVertical } from '@lucide/svelte';
	import { combine } from '@atlaskit/pragmatic-drag-and-drop/combine';
	import {
		draggable,
		dropTargetForElements,
		type ElementDropTargetEventBasePayload
	} from '@atlaskit/pragmatic-drag-and-drop/element/adapter';
	import { reworded } from '#lib/admin/announcer.svelte.ts';
	import { guarded, submitGuard } from '#lib/admin/submit-guard.svelte.ts';
	import { moveBefore } from '#lib/admin/reorder.ts';
	import { HIDE_BELOW, STACKED, type AdminColumn } from '#lib/admin/table.ts';
	import RowMenu from '#lib/components/admin/RowMenu.svelte';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import { m } from '#lib/paraglide/messages.js';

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
		expectedField = null
	}: {
		sections: readonly Section[];
		columns: readonly AdminColumn<NoInfer<Row>>[];
		cell?: import('svelte').Snippet<[Row, string]> | null;
		name: (row: Row) => string;
		action: string;
		sectionField?: string;
		testIdPrefix?: string;
		empty: import('svelte').Snippet;
		/** The last move was refused: `true` because the list had changed, else the reason. */
		refused?: boolean | string;
		/** Turns moves off: a section's order is posted whole, and a filtered one is a subset. */
		filterActive?: boolean;
		query?: string;
		/** The sections are one list in parts: a single form posts them all. */
		linked?: {
			fields: Record<string, string>;
			capacity?: Record<string, number>;
			full: (sectionId: string) => string;
			moveInto: Record<string, () => string>;
			emptySection: Record<string, () => string>;
		} | null;
		expectedField?: string | null;
		menu?: import('svelte').Snippet<[Row, string]> | null;
		dragGroup?: string | null;
		/** Takes rows from the other table of `dragGroup`; the caller posts the drop. */
		foreign?: {
			accepts: (id: string) => 'yes' | 'full' | 'no';
			full: () => string;
			drop: (id: string, sectionId: string, beforeId: string | null) => void;
			empty?: () => string;
		} | null;
	} = $props();

	// Moves need JavaScript; the columns stay regardless, so hydrating shifts nothing.
	let interactive = $state(false);
	onMount(() => (interactive = true));

	let pending = $state<Record<string, string[]>>({});

	// Across every section: a moved row is not yet in its new section's own rows.
	let ordered = $derived.by(() => {
		const byId = new Map(sections.flatMap((section) => section.rows).map((row) => [row.id, row]));
		return sections.map((section) => {
			const order = pending[section.id];
			if (!order) return section;
			return { ...section, rows: order.flatMap((id) => byId.get(id) ?? []) };
		});
	});

	let canMove = $derived(interactive && !filterActive && !submitGuard.busy);

	let isEmpty = $derived(!foreign?.empty && sections.every((section) => section.rows.length === 0));
	let columnSpan = $derived(columns.length + 2);

	let announcement = $state('');

	let over = $state<{ id: string; edge: 'top' | 'bottom'; refused?: boolean } | null>(null);

	let fullNotice = $state('');
	let turnedAway = $state<string | null>(null);

	$effect(() => {
		if (turnedAway === null || foreign?.accepts(turnedAway) === 'full') return;
		turnedAway = null;
		fullNotice = '';
	});

	const forms: Record<string, HTMLFormElement> = {};
	const handles: Record<string, HTMLButtonElement> = {};

	const hintId = $props.id();

	/** False when the row is not shown, or its handle is off. */
	export function focusRow(id: string): boolean {
		handles[id]?.focus();
		return document.activeElement === handles[id];
	}

	const register = (sectionId: string) => (form: HTMLFormElement) => {
		forms[sectionId] = form;
		return () => {
			if (forms[sectionId] === form) delete forms[sectionId];
		};
	};

	// The handle to focus again: `applyAction` resets focus after a success.
	let refocus: string | null = null;

	const ALL = '*';

	// Set only once the guard let the submit go: one that sent nothing never clears it.
	let posting: string | null = null;

	let takenBack = '';

	function submitFor(formKey: string) {
		return guarded(() => {
			posting = formKey;
			return async ({ result, update }) => {
				if (result.type !== 'success' && announcement !== takenBack) announcement = '';
				try {
					// A failure does not reload by itself, and the order on screen may be stale.
					await update({ refreshAll: true, navigate: false });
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

	function placeIn(order: Record<string, string[]>, id: string) {
		for (const [sectionId, ids] of Object.entries(order)) {
			const index = ids.indexOf(id);
			if (index !== -1) return { sectionId, index, count: ids.length };
		}
		return null;
	}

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

		const place = placeIn(next, id)!;
		const entered = !idsOf(place.sectionId).includes(id);
		for (const [sectionId, ids] of Object.entries(next)) pending[sectionId] = ids;
		refocus = keepFocus ? id : null;
		announcement = m.admin_reorder_moved({
			name: name(row),
			position: place.index + 1,
			count: place.count
		});
		const section = ordered.find((candidate) => candidate.id === place.sectionId);
		if (entered && section?.title) {
			announcement = m.admin_reorder_moved_into({
				name: name(row),
				section: section.name ?? section.title,
				position: place.index + 1,
				count: place.count
			});
		}

		// The hidden inputs render from the new order first. A keyed move also drops focus.
		await tick();
		if (keepFocus) handles[id]?.focus();
		const formKey = linked ? ALL : place.sectionId;
		if (!submitGuard.busy) forms[formKey]?.requestSubmit();
		// Otherwise nothing was sent with this move in it, and no answer would ever clear it.
		if (posting === formKey) return;
		for (const sectionId of Object.keys(next)) delete pending[sectionId];
		takenBack = reworded(announcement, m.admin_reorder_taken_back({ name: name(row) }));
		announcement = takenBack;
		await tick();
		if (keepFocus) handles[id]?.focus();
	}

	const orderNow = () =>
		Object.fromEntries(ordered.map((section) => [section.id, section.rows.map((row) => row.id)]));

	const idsOf = (sectionId: string) =>
		ordered.find((section) => section.id === sectionId)?.rows.map((row) => row.id) ?? [];

	/** `beforeId` is a row of the section moved to; null is its end. */
	function moveTo(sectionId: string, id: string, beforeId: string | null, keepFocus: boolean) {
		const from = placeIn(orderNow(), id);
		if (!from) return;
		const ids = idsOf(sectionId);
		if (from.sectionId === sectionId) {
			return apply({ [sectionId]: moveBefore(ids, id, beforeId) }, id, keepFocus);
		}
		return apply(
			{
				...orderNow(),
				[from.sectionId]: idsOf(from.sectionId).filter((other) => other !== id),
				[sectionId]: moveBefore([...ids, id], id, beforeId)
			},
			id,
			keepFocus
		);
	}

	function step(sectionId: string, id: string, delta: -1 | 1) {
		const ids = idsOf(sectionId);
		const index = ids.indexOf(id);
		if (ids[index + delta]) {
			return moveTo(sectionId, id, ids[delta < 0 ? index - 1 : index + 2] ?? null, true);
		}
		const neighbour =
			linked && ordered[ordered.findIndex((section) => section.id === sectionId) + delta];
		if (!neighbour) return;
		return moveTo(neighbour.id, id, delta < 0 ? null : (idsOf(neighbour.id)[0] ?? null), true);
	}

	const closeMenu = (event: MouseEvent) =>
		(event.currentTarget as HTMLElement).closest<HTMLElement>('[popover]')?.hidePopover();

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

	function edgeFor(
		sectionId: string,
		sourceId: string,
		targetId: string,
		pointer: { y: number; row: HTMLElement }
	): 'top' | 'bottom' {
		const ids = idsOf(sectionId);
		if (!ids.includes(sourceId)) {
			const box = pointer.row.getBoundingClientRect();
			return pointer.y > box.top + box.height / 2 ? 'bottom' : 'top';
		}
		return ids.indexOf(sourceId) < ids.indexOf(targetId) ? 'bottom' : 'top';
	}

	const wouldOverfill = (sectionId: string, sourceId: string) =>
		!idsOf(sectionId).includes(sourceId) &&
		idsOf(sectionId).length >= (linked?.capacity?.[sectionId] ?? Infinity);

	const refuses = (sectionId: string, data: Record<string, unknown>) =>
		isForeign(data)
			? foreign!.accepts(String(data.id)) === 'full'
			: wouldOverfill(sectionId, String(data.id));

	function drop(data: Record<string, unknown>, sectionId: string, beforeId: string | null) {
		over = null;
		const id = String(data.id);
		if (isForeign(data)) foreignDrop(id, sectionId, beforeId);
		else moveTo(sectionId, id, beforeId, false);
	}

	const dnd = (sectionId: string, id: string) => (handle: HTMLButtonElement) => {
		const row = handle.closest('tr')!;
		handles[id] = handle;
		const accepts = (data: Record<string, unknown>) =>
			(data.table === hintId && data.id !== id && (!!linked || data.section === sectionId)) ||
			isForeign(data);
		const edge = (data: Record<string, unknown>, y: number) =>
			edgeFor(sectionId, String(data.id), id, { y, row });
		const mark = ({ source, location }: ElementDropTargetEventBasePayload) => {
			over = {
				id,
				edge: edge(source.data, location.current.input.clientY),
				refused: refuses(sectionId, source.data)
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
				onDragEnter: mark,
				onDrag: mark,
				onDragLeave: () => {
					if (over?.id === id) over = null;
				},
				onDrop: ({ source, location }) => {
					const ids = idsOf(sectionId);
					const below = edge(source.data, location.current.input.clientY) === 'bottom';
					drop(source.data, sectionId, below ? (ids[ids.indexOf(id) + 1] ?? null) : id);
				}
			})
		);

		return () => {
			cleanup();
			if (handles[id] === handle) delete handles[id];
		};
	};

	function isForeign(data: Record<string, unknown>) {
		return (
			!!foreign &&
			!!dragGroup &&
			data.group === dragGroup &&
			data.table !== hintId &&
			foreign.accepts(String(data.id)) !== 'no'
		);
	}

	function foreignDrop(id: string, sectionId: string, beforeId: string | null) {
		if (foreign!.accepts(id) === 'full') {
			turnedAway = id;
			fullNotice = foreign!.full();
			announcement = reworded(announcement, fullNotice);
			return;
		}
		fullNotice = '';
		foreign!.drop(id, sectionId, beforeId);
	}

	const emptyTarget = (sectionId: string) => (cell: HTMLTableRowElement) =>
		dropTargetForElements({
			element: cell,
			canDrop: ({ source }) => (!!linked && source.data.table === hintId) || isForeign(source.data),
			onDragEnter: ({ source }) => {
				over = {
					id: `empty-${sectionId}`,
					edge: 'top',
					refused: refuses(sectionId, source.data)
				};
			},
			onDragLeave: () => {
				if (over?.id === `empty-${sectionId}`) over = null;
			},
			onDrop: ({ source }) => drop(source.data, sectionId, null)
		});

	// On the cells: a `<tr>` border does not render in a collapsed table.
	const EDGE = {
		top: 'sm:[&>td]:border-t-2 sm:[&>td]:border-t-accent max-sm:border-t-2 max-sm:border-t-accent',
		bottom:
			'sm:[&>td]:border-b-2 sm:[&>td]:border-b-accent max-sm:border-b-2 max-sm:border-b-accent'
	};
	const REFUSED_EDGE = {
		top: 'sm:[&>td]:border-t-2 sm:[&>td]:border-t-danger max-sm:border-t-2 max-sm:border-t-danger',
		bottom:
			'sm:[&>td]:border-b-2 sm:[&>td]:border-b-danger max-sm:border-b-2 max-sm:border-b-danger'
	};

	const MOVES = [
		{ delta: -1, testId: 'move-up', label: () => m.admin_move_up(), keys: '⌥↑' },
		{ delta: 1, testId: 'move-down', label: () => m.admin_move_down(), keys: '⌥↓' }
	] as const;
</script>

{#if isEmpty && filterActive}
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
			{refused === true ? m.admin_reorder_refused() : refused}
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
				{@const rows = section.rows}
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
										<span class="sr-only">{name(row)}</span>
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
									{#if column.cell}{@render column.cell(row)}
									{:else if cell}{@render cell(row, column.key)}{/if}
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
												onclick={(event) => {
													closeMenu(event);
													step(section.id, row.id, item.delta);
												}}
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
													<button
														type="button"
														data-testid="move-into-{target.id}"
														disabled={filterActive || full}
														aria-describedby={full ? reasonId : undefined}
														onclick={(event) => {
															closeMenu(event);
															moveTo(target.id, row.id, null, true);
														}}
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
										{#if menu}{@render menu(row, section.id)}{/if}
									</RowMenu>
								{/if}
							</td>
						</tr>
					{/each}
				</tbody>
			{/each}
		</table>
	</div>

	<p aria-live="polite" class="sr-only" data-testid="{testIdPrefix}-announcement">
		{announcement}
	</p>

	{#each linked ? [{ key: ALL, parts: ordered }] : ordered.map( (section) => ({ key: section.id, parts: [section] }) ) as form (form.key)}
		<form method="POST" {action} use:enhance={submitFor(form.key)} {@attach register(form.key)}>
			{#if sectionField && !linked}
				<input type="hidden" name={sectionField} value={form.key} />
			{/if}
			{#each form.parts as section (section.id)}
				{@const field = linked?.fields[section.id]}
				{#if expectedField}
					<!-- As the page loaded it, not as a move left it. -->
					{#each sections.find((loaded) => loaded.id === section.id)?.rows ?? [] as row (row.id)}
						<input
							type="hidden"
							name={field ? `${expectedField}.${field}` : expectedField}
							value={row.id}
						/>
					{/each}
				{/if}
				{#each section.rows as row (row.id)}
					<input type="hidden" name={field ?? 'id'} value={row.id} />
				{/each}
			{/each}
		</form>
	{/each}
{/if}
