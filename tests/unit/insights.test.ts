import { describe, expect, it } from 'vitest';
import {
	dayIn,
	drillParams,
	insightParams,
	isDay,
	isRange,
	isTimeZone,
	MAX_RANGE_DAYS,
	parseDrillParams,
	parseInsightParams
} from '../../src/lib/insights';

const parse = (search: string) => parseInsightParams(new URLSearchParams(search));

describe('isTimeZone', () => {
	it('takes an area name and UTC', () => {
		expect(isTimeZone('UTC')).toBe(true);
		expect(isTimeZone('Europe/Berlin')).toBe(true);
		expect(isTimeZone('America/Argentina/Buenos_Aires')).toBe(true);
	});

	// Postgres reads `+02:00` as two hours west, the runtime as two hours east.
	it('refuses an offset, an abbreviation and a name nobody knows', () => {
		for (const value of ['+02:00', 'UTC+2', 'EST', 'Europe/Nowhere', '', 'Europe/Berlin; x']) {
			expect(isTimeZone(value), value).toBe(false);
		}
	});
});

describe('isDay', () => {
	// Postgres raises on each of these, where the runtime reads another day.
	it('refuses a day the calendar does not have', () => {
		expect(isDay('2024-02-29')).toBe(true);
		for (const value of ['2026-02-29', '2026-02-31', '2026-04-31', '2026-01-32', '2026-13-01']) {
			expect(isDay(value), value).toBe(false);
		}
	});

	it('refuses a year whose neighbours Postgres cannot read', () => {
		for (const value of ['0000-01-01', '0001-01-01', '9999-12-31']) {
			expect(isDay(value), value).toBe(false);
		}
	});
});

describe('isRange', () => {
	it('needs two days in order, and no more than the longest span', () => {
		expect(isRange('2026-12-01', '2026-12-01')).toBe(true);
		expect(isRange('2026-12-02', '2026-12-01')).toBe(false);
		expect(isRange('2026-02-30', '2026-03-01')).toBe(false);
		expect(isRange('2026-13-01', '2026-13-02')).toBe(false);
		expect(isRange('2020-01-01', '2026-01-01')).toBe(false);
		expect(MAX_RANGE_DAYS).toBe(1096);
	});
});

describe('dayIn', () => {
	it('is the calendar day of the instant in the timezone', () => {
		const late = new Date('2026-12-01T23:30:00Z');
		expect(dayIn(late, 'UTC')).toBe('2026-12-01');
		expect(dayIn(late, 'Europe/Berlin')).toBe('2026-12-02');
		expect(dayIn(late, 'America/Los_Angeles')).toBe('2026-12-01');
	});
});

describe('parseInsightParams', () => {
	it('is thirty days in UTC, compared, when the address says nothing', () => {
		expect(parse('')).toEqual({ query: { window: 30, timezone: 'UTC' }, compare: true });
	});

	it('reads a window, a timezone and every filter', () => {
		expect(
			parse(
				'window=7&tz=Europe/Berlin&company=ACME.example&tier=nda&label=customer' +
					'&document=0B4E5A52-7C0B-4C7B-9C1B-3F4E5A6B7C8D&compare=off'
			)
		).toEqual({
			query: {
				window: 7,
				timezone: 'Europe/Berlin',
				company: 'acme.example',
				documentId: '0b4e5a52-7c0b-4c7b-9c1b-3f4e5a6b7c8d',
				tier: 'nda',
				label: 'customer'
			},
			compare: false
		});
	});

	it('prefers the days of from and to over a window', () => {
		expect(parse('from=2026-12-01&to=2026-12-07&window=90').query).toEqual({
			from: '2026-12-01',
			to: '2026-12-07',
			timezone: 'UTC'
		});
	});

	it('drops what is not a value, and never refuses', () => {
		expect(
			parse('window=31&tz=%2B02:00&company=acme&tier=secret&label=A.B&document=x&from=2026-12-07')
		).toEqual({ query: { window: 30, timezone: 'UTC' }, compare: true });
		expect(parse('from=2026-12-07&to=2026-12-01').query.window).toBe(30);
	});
});

describe('insightParams', () => {
	it('writes nothing for the defaults', () => {
		expect(insightParams({ window: 30, timezone: 'UTC' }).toString()).toBe('');
	});

	it('reads back as what it was given', () => {
		const query = {
			from: '2026-12-01',
			to: '2026-12-07',
			timezone: 'Europe/Berlin',
			company: 'acme.example',
			tier: 'request' as const,
			label: 'customer'
		};
		expect(parseInsightParams(insightParams(query, false))).toEqual({ query, compare: false });
	});
});

describe('drill params', () => {
	it('always name the window, so the list is bounded as the chart was', () => {
		const params = drillParams({ window: 30, timezone: 'UTC' }, { weekday: 1, hour: 9 });
		expect(params.toString()).toBe('window=30&weekday=1&hour=9&segment=all');
	});

	it('carry the days of a range, the filters and the mark', () => {
		const params = drillParams(
			{ from: '2026-12-01', to: '2026-12-07', timezone: 'Europe/Berlin', company: 'acme.example' },
			{ bucket: '2026-12-03', stage: 'approved' }
		);
		expect(parseInsightParams(params).query).toMatchObject({
			from: '2026-12-01',
			to: '2026-12-07',
			timezone: 'Europe/Berlin',
			company: 'acme.example'
		});
		expect(parseDrillParams(params)).toEqual({
			bucket: '2026-12-03',
			stage: 'approved',
			weekday: undefined,
			hour: undefined,
			wait: undefined
		});
	});

	it('drop a weekday, hour, stage or bin out of range', () => {
		expect(
			parseDrillParams(new URLSearchParams('weekday=8&hour=24&stage=submitted&wait=6&bucket=x'))
		).toEqual({
			bucket: undefined,
			weekday: undefined,
			hour: undefined,
			stage: undefined,
			wait: undefined
		});
		expect(parseDrillParams(new URLSearchParams('weekday=7&hour=0&wait=5'))).toMatchObject({
			weekday: 7,
			hour: 0,
			wait: 5
		});
	});
});
