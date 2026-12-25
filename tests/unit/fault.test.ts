import { DrizzleQueryError } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { faultFields } from '../../src/lib/server/fault';

describe('faultFields', () => {
	it('names a failed query by its statement and code, never by its values', () => {
		const cause = Object.assign(new Error('invalid input'), { code: '22P02' });
		const fields = faultFields(
			new DrizzleQueryError('SELECT $1::int', ['person@acme.example'], cause)
		);

		expect(fields).toEqual({ name: 'DrizzleQueryError', code: '22P02', query: 'SELECT $1::int' });
	});

	it('keeps the message of any other error', () => {
		expect(faultFields(new Error('SMTP_URL is not set'))).toEqual({
			message: 'SMTP_URL is not set'
		});
	});
});
