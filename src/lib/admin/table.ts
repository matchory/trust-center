import {
	columnFilteringFeature,
	createFilteredRowModel,
	createSortedRowModel,
	filterFn_includesString,
	globalFilteringFeature,
	rowSortingFeature,
	sortFn_alphanumeric,
	tableFeatures,
	type ColumnDef,
	type RowData
} from '@tanstack/svelte-table';
import type { Snippet } from 'svelte';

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
 * One sorting function is registered, not the built-in registry: `auto`
 * resolution looks a name up here and warns when it is missing, so an explicit
 * `alphanumeric` per sortable column keeps the bundle to what is used and the
 * console free of dev-time warnings. It compares numeric chunks numerically, so
 * a `sortValue` may return a timestamp or an ISO string and still order right.
 */
export const TABLE_FEATURES = tableFeatures({
	columnFilteringFeature,
	globalFilteringFeature,
	rowSortingFeature,
	filteredRowModel: createFilteredRowModel(),
	sortedRowModel: createSortedRowModel(),
	filterFns: { includesString: filterFn_includesString },
	sortFns: { alphanumeric: sortFn_alphanumeric }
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

/** The class that hides a column below its breakpoint. Static strings, because
 *  Tailwind cannot see a class assembled at runtime. */
export const HIDE_BELOW: Record<'sm' | 'md' | 'lg', string> = {
	sm: 'hidden sm:table-cell',
	md: 'hidden md:table-cell',
	lg: 'hidden lg:table-cell'
};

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
		sortFn: 'alphanumeric' as const
	}));
}
