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
		// v9 silently refuses to sort a column that has no `accessorFn`.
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
		// `alphanumeric` puts `01491…` after `1ccd…`, `text` orders timestamps by digit count and
		// `basic` ranks `Zebra` above `acme`.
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
		// v9 filters only a column with an accessor, though `globalFilterFn` reads `searchText` itself.
		const defs = columnDefsFrom<Row>(
			[{ key: 'requester', header: 'Requester', sortValue: (r) => r.email }],
			(r) => r.email
		) as Built[];

		expect(defs[0]!.accessorFn).toBeDefined();
		expect(defs[0]!.enableSorting).toBe(true);
	});

	it('keeps rows without a value last in both directions', () => {
		const [def] = columnDefsFrom<Row>(
			[{ key: 'expiresAt', header: 'Expires', sortValue: () => undefined }],
			null
		);

		expect(def!.sortUndefined).toBe('last');
	});
});
