import {
	columnFilteringFeature,
	constructSortFn,
	createFilteredRowModel,
	createSortedRowModel,
	filterFn_includesString,
	globalFilteringFeature,
	rowSortingFeature,
	tableFeatures,
	type ColumnDef,
	type RowData
} from '@tanstack/svelte-table';
import type { Snippet } from 'svelte';

/**
 * How every sortable column compares, in one function.
 *
 * Numbers numerically, everything else as case-insensitive text — dispatched per
 * comparison, because a `sortValue` returns `string | number` and the value
 * itself is therefore the only thing that has to be consulted. An earlier
 * version made the call site declare which it wanted, which was a second way of
 * saying what the return type already said.
 *
 * None of the three built-ins does this. `alphanumeric` is a *natural* sort — it
 * splits values into numeric chunks and compares those numerically, so `01491…`
 * orders after `1ccd…`, which is right for `item2` before `item10` and wrong for
 * anything a reader expects in dictionary order (found by watching the queue's
 * sort assertion fail). `text` stringifies a number, so timestamps would order
 * by digit count the moment two of them differed in length. `basic` compares
 * strings case-sensitively, which puts `Zebra GmbH` above `acme AG`.
 */
const compareSortValues = constructSortFn({
	sort: (a, b) => {
		if (typeof a === 'number' && typeof b === 'number') return a === b ? 0 : a > b ? 1 : -1;

		const left = String(a ?? '').toLowerCase();
		const right = String(b ?? '').toLowerCase();

		return left === right ? 0 : left > right ? 1 : -1;
	}
});

/**
 * The console's table features, declared once.
 *
 * v9 makes features opt-in, and the row-model slot follows its prerequisite
 * feature in the same call — `filteredRowModel` is what `globalFilteringFeature`
 * needs to do anything, and `sortedRowModel` what `rowSortingFeature` needs.
 * Declaring this per call site would mean sixteen chances to forget one.
 *
 * **Sorting arrived in phase 4.** An earlier version of this comment said it was
 * deliberately absent until a screen drew a sortable header; the repository
 * owner took it with the work screens instead, because it is one change to the
 * funnel rather than one per screen. What is still deliberately absent is
 * **pagination**, and it must stay absent: `/admin/audit` is keyset-paginated on
 * `seq`, and registering `paginatedRowModel` there would pull 1,204 events into
 * the payload while looking like an improvement (spec §5.1).
 *
 * One sorting function is registered, and it is this console's own
 * (`compareSortValues` above, which says why none of the built-ins fits). Naming
 * it explicitly per column rather than leaving `sortFn` at `auto` keeps the
 * bundle to what is used: `auto` resolves a *name* against this registry and
 * warns when it is missing.
 */
export const TABLE_FEATURES = tableFeatures({
	columnFilteringFeature,
	globalFilteringFeature,
	rowSortingFeature,
	filteredRowModel: createFilteredRowModel(),
	sortedRowModel: createSortedRowModel(),
	filterFns: { includesString: filterFn_includesString },
	sortFns: { compare: compareSortValues }
});

export type AdminFeatures = typeof TABLE_FEATURES;

/**
 * A column as a call site declares one.
 *
 * The type parameter defaults to `unknown` rather than `never` on purpose:
 * `/admin/_states` annotates its demo columns `AdminColumn[]`, and a `never`
 * default makes `Snippet<[never]>` unassignable to that table's row type —
 * which fails `pnpm check` in a file that has nothing to do with the change.
 */
export interface AdminColumn<Row = unknown> {
	key: string;
	header: string;
	/**
	 * The viewport below which the column is not rendered — A9: "the columns
	 * Firma and Erteilt move into the detail view".
	 *
	 * CSS, not TanStack's column visibility, and deliberately: visibility there
	 * is JS state, so a no-JS narrow viewport would get every column and a
	 * horizontally broken table (spec §5.1). The breakpoint is declared here and
	 * emitted as a class.
	 *
	 * It stays on this type rather than moving into TanStack's `columnMeta`: the
	 * meta slot is declared once for every table, so it cannot carry a row-typed
	 * `cell` snippet, and splitting one column's properties across two
	 * declarations to move a single string is worse than either.
	 */
	hideBelow?: 'sm' | 'md' | 'lg';
	/**
	 * This column's markup — §5.2's per-column cell, which is what replaces a
	 * page's one large `{#if key === '…'}` chain. Declared in the *template*, so
	 * a page builds its `columns` array in the `<DataTable columns={[…]} />`
	 * attribute: a snippet declared in markup is not in scope in `<script>`.
	 *
	 * Omitted, the column falls back to `DataTable`'s page-wide `cell` snippet,
	 * which is how the screens phases 4 and 5 have not rebuilt keep working
	 * unchanged.
	 */
	cell?: Snippet<[Row]>;
	/**
	 * What this column sorts on, and whether it sorts at all: its presence is
	 * what makes the header a button. It doubles as the column's TanStack
	 * accessor, because v9 refuses to sort a column that has none.
	 */
	sortValue?: (row: Row) => string | number;
}

/**
 * One thing an operator can do to a row, for `DataTable`'s action column.
 *
 * Data rather than a snippet, because the column decides its own shape from how
 * many a row has — one is drawn as itself, several go behind a `…` menu — and a
 * snippet cannot be counted. A2 and A4 drew the two shapes on different screens;
 * deciding it here is what stops the screens from disagreeing about it.
 *
 * Either a link (`href`) or a POST to an action on the current page, with the
 * fields it needs. `testId` is the caller's, used verbatim, so the contract a
 * spec asserts is written at the call site and not assembled here.
 */
export type RowAction = {
	label: string;
	testId: string;
	/**
	 * Which record the action is about, for a screen reader only: a column of
	 * "Review" links reads as the same link over and over out of its row.
	 */
	context?: string;
} & (
	| {
			href: string;
			/** A2's `Review` is a button and its `Open →` a link; only a lone action shows it. */
			kind?: 'button' | 'link';
	  }
	| {
			action: string;
			fields: Record<string, string>;
			tone?: 'danger';
			/**
			 * What is lost, for an action that loses something: the entry then
			 * opens a confirmation with this sentence and the confirming submit
			 * (`{testId}-confirm`) rather than posting on the first press.
			 */
			confirm?: string;
	  }
);

/** The class that hides a column below its breakpoint. Static strings, because
 *  Tailwind cannot see a class assembled at runtime. */
export const HIDE_BELOW: Record<'sm' | 'md' | 'lg', string> = {
	sm: 'hidden sm:table-cell',
	md: 'hidden md:table-cell',
	lg: 'hidden lg:table-cell'
};

/**
 * Both tables below `sm`: each row is a block of its own, so nothing scrolls
 * sideways on a phone. The name leads, with the handle or the disclosure before
 * it and the `…` menu after it; every other cell is a line under the name,
 * introduced by its column's header; a lone action comes last.
 *
 * CSS over the same `<table>`, so there is one copy of every cell and its test
 * ids. The header comes from `data-label` through `content`, not as text in the
 * cell, for the same reason. The header row goes, and with it sorting: a list
 * on a phone is in the server's order.
 */
export const STACKED = {
	/** The `<table>`, its `<tbody>`s, and any row or cell that spans the table. */
	block: 'max-sm:block',
	head: 'max-sm:hidden',
	row: 'max-sm:grid max-sm:grid-cols-[auto_minmax(0,1fr)_auto] max-sm:items-center max-sm:gap-y-1 max-sm:px-4 max-sm:py-3',
	/** The handle or the disclosure. */
	lead: 'max-sm:col-start-1 max-sm:row-start-1 max-sm:p-0 max-sm:pr-2',
	first: 'max-sm:col-start-2 max-sm:row-start-1 max-sm:min-w-0 max-sm:p-0 max-sm:wrap-anywhere',
	rest: 'max-sm:col-start-2 max-sm:col-end-4 max-sm:min-w-0 max-sm:p-0 max-sm:wrap-anywhere max-sm:data-label:before:mr-2 max-sm:data-label:before:text-ink-muted max-sm:data-label:before:content-[attr(data-label)]',
	menu: 'max-sm:col-start-3 max-sm:row-start-1 max-sm:p-0 max-sm:pl-2',
	action: 'max-sm:col-start-2 max-sm:col-end-4 max-sm:p-0 max-sm:pt-1 max-sm:text-left'
} as const;

/**
 * One TanStack column def per declared column.
 *
 * Here rather than inline in the component so the two decisions it encodes can
 * be asserted without a DOM: which columns sort, and which column carries the
 * accessor the global filter's eligibility gate demands.
 *
 * No `ColumnDef.cell`: the caller owns the markup (its own `cell` snippet, or
 * the table's), and TanStack owns the row model. The accessor is the sort value
 * where there is one and the caller's `searchText` on the first column
 * otherwise — v9's `column_getCanGlobalFilter` refuses a column with no
 * `accessorFn`, so a table of pure display columns would filter nothing and the
 * search box would silently stop working.
 */
export function columnDefsFrom<Row extends RowData>(
	columns: readonly AdminColumn<Row>[],
	searchText: ((row: Row) => string) | null
): ColumnDef<AdminFeatures, Row>[] {
	return columns.map((column, index) => ({
		id: column.key,
		header: column.header,
		accessorFn:
			column.sortValue ?? (index === 0 && searchText ? (row: Row) => searchText(row) : undefined),
		enableSorting: column.sortValue !== undefined,
		sortFn: 'compare'
	}));
}
