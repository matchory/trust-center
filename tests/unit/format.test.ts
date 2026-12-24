import { describe, expect, it } from 'vitest';
import {
	elapsedParts,
	fileValidity,
	formatBytes,
	formatDate,
	formatDateTime,
	formatDay
} from '../../src/lib/format';

const now = new Date('2026-06-01T12:00:00Z');

describe('fileValidity', () => {
	it('is current when there are no dates at all', () => {
		expect(fileValidity({ validFrom: null, validUntil: null }, now)).toBe('current');
	});

	it('is current inside the validity window', () => {
		expect(
			fileValidity(
				{
					validFrom: new Date('2026-01-01T00:00:00Z'),
					validUntil: new Date('2027-01-01T00:00:00Z')
				},
				now
			)
		).toBe('current');
	});

	it('is expiring within 60 days of validUntil', () => {
		expect(
			fileValidity({ validFrom: null, validUntil: new Date('2026-07-01T00:00:00Z') }, now)
		).toBe('expiring');
	});

	it('is expired after validUntil', () => {
		expect(
			fileValidity({ validFrom: null, validUntil: new Date('2026-05-31T00:00:00Z') }, now)
		).toBe('expired');
	});

	it('is not expired until the last valid day is over', () => {
		const file = { validFrom: null, validUntil: new Date('2026-05-31T00:00:00Z') };
		expect(fileValidity(file, new Date('2026-05-31T00:00:00Z'))).toBe('expiring');
		expect(fileValidity(file, new Date('2026-05-31T23:59:59.999Z'))).toBe('expiring');
		expect(fileValidity(file, new Date('2026-06-01T00:00:00Z'))).toBe('expired');
	});

	it('is not-yet-valid before validFrom', () => {
		expect(
			fileValidity({ validFrom: new Date('2026-09-01T00:00:00Z'), validUntil: null }, now)
		).toBe('not-yet-valid');
	});
});

describe('formatBytes', () => {
	it('formats with the locale’s decimal separator', () => {
		expect(formatBytes(1_500_000, 'de')).toMatch(/1,5\s?MB/);
		expect(formatBytes(1_500_000, 'en')).toMatch(/1\.5\s?MB/);
	});

	it('formats small files in kilobytes', () => {
		expect(formatBytes(2048, 'en')).toMatch(/2(\.0)?\s?kB/);
	});
});

describe('formatDate', () => {
	it('formats in the requested locale', () => {
		expect(formatDate(new Date('2026-03-09T00:00:00Z'), 'de')).toBe('09.03.2026');
	});
});

describe('formatDay', () => {
	it('names the month in English, so the day and month cannot be swapped', () => {
		expect(formatDay(new Date('2028-01-12T00:00:00Z'), 'en')).toBe('Jan 12, 2028');
	});

	it('keeps the day-first numeric date in German', () => {
		expect(formatDay(new Date('2028-01-12T00:00:00Z'), 'de')).toBe('12.01.2028');
	});
});

describe('formatDateTime', () => {
	const at = new Date('2026-12-09T07:35:18Z');

	it('reads as a date and a time in UTC, in English', () => {
		expect(formatDateTime(at, 'en')).toBe('Dec 9, 2026, 07:35:18 UTC');
	});

	it('reads as a date and a time in UTC, in German', () => {
		expect(formatDateTime(at, 'de')).toBe('9. Dez. 2026, 07:35:18 UTC');
	});
});

describe('elapsedParts', () => {
	const now = new Date('2026-12-09T12:00:00Z');

	it('carries minutes, so the first hour does not read as no wait at all', () => {
		expect(elapsedParts(new Date('2026-12-09T11:35:30Z'), now)).toEqual({
			days: 0,
			hours: 0,
			minutes: 24
		});
	});

	it('splits a long wait into days, hours and the minutes left over', () => {
		expect(elapsedParts(new Date('2026-12-07T09:15:00Z'), now)).toEqual({
			days: 2,
			hours: 2,
			minutes: 45
		});
	});

	it('reads a time in the future as no wait rather than a negative one', () => {
		expect(elapsedParts(new Date('2026-12-09T12:05:00Z'), now)).toEqual({
			days: 0,
			hours: 0,
			minutes: 0
		});
	});
});
