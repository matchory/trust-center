import { describe, expect, it } from 'vitest';
import { planFrequency } from '../../src/lib/server/audit/frequency';
import { bucketDays } from '../../src/lib/components/charts/time';
import { filterFrom } from '../../src/routes/(admin)/admin/audit/filter';
import { bucketStart, nextBucket } from '../../src/lib/time-buckets';

const at = (iso: string) => new Date(iso);
const iso = (dates: Date[]) => dates.map((date) => date.toISOString());

describe('planFrequency', () => {
	it('covers the last thirty days by day when no range is given', () => {
		const plan = planFrequency({}, at('2026-12-23T09:30:00Z'))!;

		expect(plan.unit).toBe('day');
		expect(plan.starts).toHaveLength(30);
		expect(plan.starts[0]!.toISOString()).toBe('2026-11-24T00:00:00.000Z');
		expect(plan.starts.at(-1)!.toISOString()).toBe('2026-12-23T00:00:00.000Z');
	});

	it('counts back from the end of the range when only that is given', () => {
		const plan = planFrequency({ to: at('2026-03-10T23:59:59.999Z') }, at('2026-12-23T09:30:00Z'))!;

		expect(plan.starts[0]!.toISOString()).toBe('2026-02-09T00:00:00.000Z');
		expect(plan.starts.at(-1)!.toISOString()).toBe('2026-03-10T00:00:00.000Z');
	});

	it('shows one day by the hour', () => {
		const plan = planFrequency({
			from: at('2026-12-22T00:00:00.000Z'),
			to: at('2026-12-22T23:59:59.999Z')
		})!;

		expect(plan.unit).toBe('hour');
		expect(plan.starts).toHaveLength(24);
	});

	it('widens the bucket as the range grows', () => {
		const unit = (from: string, to: string) => planFrequency({ from: at(from), to: at(to) })!.unit;

		expect(unit('2026-09-22T00:00:00Z', '2026-12-22T23:59:59Z')).toBe('day');
		expect(unit('2026-06-01T00:00:00Z', '2026-12-22T23:59:59Z')).toBe('week');
		expect(unit('2022-01-01T00:00:00Z', '2026-12-22T23:59:59Z')).toBe('month');
		expect(unit('2000-01-01T00:00:00Z', '2026-12-22T23:59:59Z')).toBe('year');
	});

	it('starts a week on Monday, across a year boundary', () => {
		const plan = planFrequency({
			from: at('2026-06-01T00:00:00Z'),
			to: at('2027-01-03T23:59:59.999Z')
		})!;

		expect(plan.starts[0]!.toISOString()).toBe('2026-06-01T00:00:00.000Z');
		expect(plan.starts.at(-1)!.toISOString()).toBe('2026-12-28T00:00:00.000Z');
	});

	it('has nothing to show for a range that ends before it starts', () => {
		expect(
			planFrequency({ from: at('2026-12-23T00:00:00Z'), to: at('2026-12-01T00:00:00Z') })
		).toBeNull();
	});

	it('gives up on a range no chart could show', () => {
		expect(
			planFrequency({ from: at('0001-01-01T00:00:00Z'), to: at('2026-12-01T00:00:00Z') })
		).toBeNull();
	});
});

describe('buckets', () => {
	const wide = { from: at('2020-01-01T00:00:00.000Z'), to: at('2030-01-01T00:00:00.000Z') };

	it('names the first and last day of a bucket', () => {
		expect(bucketDays('2026-02-01T00:00:00.000Z', 'month', wide)).toEqual({
			from: '2026-02-01',
			to: '2026-02-28'
		});
		expect(bucketDays('2026-12-28T00:00:00.000Z', 'week', wide)).toEqual({
			from: '2026-12-28',
			to: '2027-01-03'
		});
	});

	it('keeps an edge bucket inside the range it was counted in', () => {
		const range = { from: at('2026-06-04T00:00:00.000Z'), to: at('2026-12-22T23:59:59.999Z') };

		expect(bucketDays('2026-06-01T00:00:00.000Z', 'week', range)).toEqual({
			from: '2026-06-04',
			to: '2026-06-07'
		});
		expect(bucketDays('2026-12-21T00:00:00.000Z', 'week', range)).toEqual({
			from: '2026-12-21',
			to: '2026-12-22'
		});
	});

	it('steps a month and a year by the calendar', () => {
		expect(
			iso([
				nextBucket(at('2026-01-01T00:00:00Z'), 'month'),
				nextBucket(at('2026-12-01T00:00:00Z'), 'month'),
				nextBucket(at('2026-01-01T00:00:00Z'), 'year')
			])
		).toEqual(['2026-02-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z']);
	});

	it('floors a Sunday to the Monday before it', () => {
		expect(bucketStart(at('2026-12-27T18:00:00Z'), 'week').toISOString()).toBe(
			'2026-12-21T00:00:00.000Z'
		);
	});
});

describe('the date fields', () => {
	it('ignore a year Postgres does not have', () => {
		const filter = filterFrom(new URLSearchParams({ from: '0000-01-01', to: '0001-01-31' }));

		expect(filter.from).toBeUndefined();
		expect(filter.to?.toISOString()).toBe('0001-01-31T23:59:59.999Z');
	});
});
