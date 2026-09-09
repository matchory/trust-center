import {
	columnFilteringFeature,
	createFilteredRowModel,
	filterFn_includesString,
	globalFilteringFeature,
	tableFeatures
} from '@tanstack/svelte-table';

/**
 * The console's table features, declared once.
 *
 * v9 makes features opt-in, and the row-model slot follows its prerequisite
 * feature in the same call — `filteredRowModel` is what `globalFilteringFeature`
 * needs to do anything. Declaring this per call site would mean sixteen chances
 * to forget one.
 *
 * Sorting and pagination are **deliberately absent**. Sorting arrives with the
 * screens that draw a sortable header (phases 4–5), and pagination must never
 * arrive at all for `/admin/audit`: that page is keyset-paginated on `seq`, and
 * switching on `rowPaginationFeature` there would pull 1,204 events into the
 * payload while looking like an improvement (spec §5.1).
 */
export const TABLE_FEATURES = tableFeatures({
	columnFilteringFeature,
	globalFilteringFeature,
	filteredRowModel: createFilteredRowModel(),
	filterFns: { includesString: filterFn_includesString }
});

/** A column as the 16 existing call sites declare one. */
export interface AdminColumn {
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
	 */
	hideBelow?: 'sm' | 'md' | 'lg';
}

/** The class that hides a column below its breakpoint. Static strings, because
 *  Tailwind cannot see a class assembled at runtime. */
export const HIDE_BELOW: Record<'sm' | 'md' | 'lg', string> = {
	sm: 'hidden sm:table-cell',
	md: 'hidden md:table-cell',
	lg: 'hidden lg:table-cell'
};
