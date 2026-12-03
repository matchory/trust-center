import { describe, expect, it } from 'vitest';
import { columnDefsFrom } from '../../src/lib/admin/table';

interface Row {
	id: string;
	email: string;
	createdAt: Date;
}

const row: Row = {
	id: 'r1',
	email: 'ada@acme.example',
	createdAt: new Date('2026-09-01T00:00:00Z')
};

/**
 * `ColumnDef` is a union (display / accessor / group), so `accessorFn` is not a
 * property of every member. The defs this builds are accessor defs; reading
 * them through this shape keeps the assertions honest without widening the
 * function's return type to something `createTable` would not accept.
 */
type Built = {
	enableSorting?: boolean;
	sortFn?: string;
	accessorFn?: (row: Row, index: number) => unknown;
};

describe('columnDefsFrom', () => {
	it('makes a column sortable exactly when it declares a sort value', () => {
		const defs = columnDefsFrom<Row>(
			[
				{ key: 'requester', header: 'Requester' },
				{ key: 'requestedAt', header: 'Requested', sortValue: (r) => r.createdAt.getTime() }
			],
			null
		) as Built[];

		expect(defs[0]!.enableSorting).toBe(false);
		expect(defs[1]!.enableSorting).toBe(true);
		// v9's `column_getCanSort` refuses a column with no `accessorFn`, so the
		// sort value *is* the accessor. A sortable column without one renders a
		// header button that silently does nothing.
		expect(defs[1]!.accessorFn?.(row, 0)).toBe(row.createdAt.getTime());
	});

	it('keeps the search accessor on the first column when it does not sort', () => {
		const defs = columnDefsFrom<Row>(
			[
				{ key: 'requester', header: 'Requester' },
				{ key: 'requestedAt', header: 'Requested' }
			],
			(r) => r.email
		) as Built[];

		expect(defs[0]!.accessorFn?.(row, 0)).toBe(row.email);
		expect(defs[1]!.accessorFn).toBeUndefined();
	});

	it('gives every sortable column the console’s own comparator', () => {
		// One comparator, not a built-in and not a per-column choice: it dispatches
		// on the value, which is the only thing that knows whether it is a number.
		// `alphanumeric` would put `01491…` after `1ccd…` (natural sort), `text`
		// would order timestamps by digit count, and `basic` would rank `Zebra` above
		// `acme`.
		const defs = columnDefsFrom<Row>(
			[
				{ key: 'requester', header: 'Requester', sortValue: (r) => r.email },
				{ key: 'requestedAt', header: 'Requested', sortValue: (r) => r.createdAt.getTime() }
			],
			null
		) as Built[];

		expect(defs.map((def) => def.sortFn)).toEqual(['compare', 'compare']);
	});

	it('lets a sortable first column keep the search box working', () => {
		// The global filter reads `searchText` itself — `globalFilterFn` ignores
		// the cell value — so the first column's accessor exists only to satisfy
		// v9's eligibility gate. A sort value taking its place must therefore not
		// turn filtering off, which is what makes the queue's first column
		// (requester) both searchable and sortable.
		const defs = columnDefsFrom<Row>(
			[{ key: 'requester', header: 'Requester', sortValue: (r) => r.email }],
			(r) => r.email
		) as Built[];

		expect(defs[0]!.accessorFn).toBeDefined();
		expect(defs[0]!.enableSorting).toBe(true);
	});
});
