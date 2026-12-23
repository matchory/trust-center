import { describe, expect, it } from 'vitest';
import { decodeCursor, encodeCursor } from '../../src/lib/server/rest/activity';

describe('activity cursor', () => {
	it('round-trips a position', () => {
		const position = { generation: 7n, xid: 123456789n, seq: 42n };
		expect(decodeCursor(encodeCursor(position))).toEqual(position);
	});

	it('round-trips values above 2^53', () => {
		const position = {
			generation: 9007199254740997n,
			xid: 9007199254740993n,
			seq: 9007199254740995n
		};
		expect(decodeCursor(encodeCursor(position))).toEqual(position);
	});

	// Consumers still hold cursors from before generations existed.
	it('reads a cursor without a generation as generation zero', () => {
		expect(decodeCursor('MTQ3Mjo4MjEz')).toEqual({ generation: 0n, xid: 1472n, seq: 8213n });
	});

	it('reads the documented example', () => {
		expect(decodeCursor('MDoxNDcyOjgyMTM')).toEqual({ generation: 0n, xid: 1472n, seq: 8213n });
	});

	it('is null for a missing cursor, which is the first page', () => {
		expect(decodeCursor(null)).toBeNull();
		expect(decodeCursor('')).toBeNull();
	});

	it('refuses a cursor a caller made up', () => {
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
			// Past what a `bigint` holds: Postgres would raise a range error, a 500 instead of a 400.
			Buffer.from('1:99999999999999999999').toString('base64url'),
			Buffer.from('9223372036854775808:1').toString('base64url'),
			Buffer.from('9223372036854775808:1:1').toString('base64url')
		]) {
			expect(decodeCursor(bad), bad).toBeNull();
		}
	});
});
