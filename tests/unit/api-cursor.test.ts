import { describe, expect, it } from 'vitest';
import { decodeCursor, encodeCursor } from '../../src/lib/server/api/activity';

describe('activity cursor', () => {
	it('round-trips a position', () => {
		const position = { xid: 123456789n, seq: 42n };
		expect(decodeCursor(encodeCursor(position))).toEqual(position);
	});

	it('round-trips values above 2^53', () => {
		// xid is epoch-extended xid8 and seq is bigserial: both outrun a JS
		// number, which is why they are bigint everywhere in this module.
		const position = { xid: 9007199254740993n, seq: 9007199254740995n };
		expect(decodeCursor(encodeCursor(position))).toEqual(position);
	});

	// A cursor keyed on `xmin` has the same format, and for the rows it can
	// name the same numbers, as one keyed on `audit_event_xid` (backlog
	// `ACTIVITY-SCAN`): the one the API reference shows must still decode.
	it('reads a cursor keyed on xmin', () => {
		expect(decodeCursor('MTQ3Mjo4MjEz')).toEqual({ xid: 1472n, seq: 8213n });
	});

	it('is null for a missing cursor, which is the first page', () => {
		expect(decodeCursor(null)).toBeNull();
		expect(decodeCursor('')).toBeNull();
	});

	it('refuses a cursor a caller made up', () => {
		// Opaque means a caller cannot construct one (spec §7.1.1). Every one of
		// these must be refused rather than coerced into a position.
		for (const bad of [
			'42',
			'not-base64',
			Buffer.from('42').toString('base64url'),
			Buffer.from('a:b').toString('base64url'),
			Buffer.from('-1:5').toString('base64url'),
			Buffer.from('1:2:3').toString('base64url'),
			Buffer.from('1.5:2').toString('base64url'),
			Buffer.from(':').toString('base64url'),
			// Past what a `bigint` column holds: Postgres would answer with a range
			// error, and the caller with a 500 instead of the 400 a bad cursor gets.
			Buffer.from('1:99999999999999999999').toString('base64url'),
			Buffer.from('9223372036854775808:1').toString('base64url')
		]) {
			expect(decodeCursor(bad), bad).toBeNull();
		}
	});
});
