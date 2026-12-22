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

// No built-in fits: `alphanumeric` compares digit runs as numbers, `text` orders numbers by digit
// count, and `basic` is case-sensitive.
const compareSortValues = constructSortFn({
	sort: (a, b) => {
		if (typeof a === 'number' && typeof b === 'number') return a === b ? 0 : a > b ? 1 : -1;

		const left = String(a ?? '').toLowerCase();
		const right = String(b ?? '').toLowerCase();

		return left === right ? 0 : left > right ? 1 : -1;
	}
});

// No pagination: `/admin/audit` is keyset-paginated, and `paginatedRowModel` would load every
// event.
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

/** `unknown`, not `never`: `Snippet<[never]>` is not assignable to a table's row type. */
export interface AdminColumn<Row = unknown> {
	key: string;
	header: string;
	/** CSS, not TanStack's column visibility, which needs JavaScript. */
	hideBelow?: 'sm' | 'md' | 'lg';
	cell?: Snippet<[Row]>;
	/** Also the column's accessor: TanStack refuses to sort a column without one. */
	sortValue?: (row: Row) => string | number | undefined;
}

export type RowAction = {
	label: string;
	testId: string;
	context?: string;
} & (
	| {
			href: string;
			kind?: 'button' | 'link';
	  }
	| {
			action: string;
			fields: Record<string, string>;
			tone?: 'danger';
			confirm?: string;
	  }
);

/** Static strings: Tailwind cannot see a class assembled at runtime. */
export const HIDE_BELOW: Record<'sm' | 'md' | 'lg', string> = {
	sm: 'hidden sm:table-cell',
	md: 'hidden md:table-cell',
	lg: 'hidden lg:table-cell'
};

export const STACKED = {
	block: 'max-sm:block',
	head: 'max-sm:hidden',
	row: 'max-sm:grid max-sm:grid-cols-[auto_minmax(0,1fr)_auto] max-sm:items-center max-sm:gap-y-1 max-sm:px-4 max-sm:py-3',
	lead: 'max-sm:col-start-1 max-sm:row-start-1 max-sm:p-0 max-sm:pr-2',
	first: 'max-sm:col-start-2 max-sm:row-start-1 max-sm:min-w-0 max-sm:p-0 max-sm:wrap-anywhere',
	rest: 'max-sm:col-start-2 max-sm:col-end-4 max-sm:min-w-0 max-sm:p-0 max-sm:wrap-anywhere max-sm:data-label:before:mr-2 max-sm:data-label:before:text-ink-muted max-sm:data-label:before:content-[attr(data-label)]',
	menu: 'max-sm:col-start-3 max-sm:row-start-1 max-sm:p-0 max-sm:pl-2',
	action: 'max-sm:col-start-2 max-sm:col-end-4 max-sm:p-0 max-sm:pt-1 max-sm:text-left'
} as const;

/** The first column always gets an accessor: the global filter skips columns without one. */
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
		sortFn: 'compare',
		sortUndefined: 'last'
	}));
}
