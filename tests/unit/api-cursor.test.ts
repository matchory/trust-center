import { describe, expect, it } from 'vitest';
import { decodeCursor, encodeCursor } from '../../src/lib/server/rest/activity';

describe('activity cursor', () => {
	it('round-trips a position', () => {
		const position = { generation: 7n, xid: 123456789n, seq: 42n };
		expect(decodeCursor(encodeCursor(position))).toEqual(position);
	});

	it('round-trips values above 2^53', () => {
		// xid is epoch-extended xid8, seq is bigserial and a generation is 63
		// random bits: all three outrun a JS number, which is why they are bigint
		// everywhere in this module.
		const position = {
			generation: 9007199254740997n,
			xid: 9007199254740993n,
			seq: 9007199254740995n
		};
		expect(decodeCursor(encodeCursor(position))).toEqual(position);
	});

	// The cursor consumers hold from before cursors carried a generation, and
	// the one keyed on `xmin` before that (backlog `ACTIVITY-SCAN`): two values,
	// read as generation zero, which is what a database whose ids were never
	// rebuilt is in. `readActivity` refuses it once they have been.
	it('reads a cursor without a generation as generation zero', () => {
		expect(decodeCursor('MTQ3Mjo4MjEz')).toEqual({ generation: 0n, xid: 1472n, seq: 8213n });
	});

	// The one the API reference shows (docs/self-hosting.md §14).
	it('reads the documented example', () => {
		expect(decodeCursor('MDoxNDcyOjgyMTM')).toEqual({ generation: 0n, xid: 1472n, seq: 8213n });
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
			Buffer.from('1:2:3:4').toString('base64url'),
			Buffer.from(':2:3').toString('base64url'),
			Buffer.from('1.5:2').toString('base64url'),
			Buffer.from(':').toString('base64url'),
			// Past what a `bigint` column holds: Postgres would answer with a range
			// error, and the caller with a 500 instead of the 400 a bad cursor gets.
			Buffer.from('1:99999999999999999999').toString('base64url'),
			Buffer.from('9223372036854775808:1').toString('base64url'),
			Buffer.from('9223372036854775808:1:1').toString('base64url')
		]) {
			expect(decodeCursor(bad), bad).toBeNull();
		}
	});
});
