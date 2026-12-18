import { DrizzleQueryError } from 'drizzle-orm/errors';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { handleError } from '../../src/hooks.server';
import { fakeEvent } from '../helpers/hooks';

afterEach(() => vi.restoreAllMocks());

describe('handleError', () => {
	it('logs a failed query without the values bound to it', async () => {
		const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
		const infos = vi.spyOn(console, 'log').mockImplementation(() => {});

		// What drizzle raises when Postgres refuses a bound value.
		const personal = [
			'someone-else@acme.example',
			'Nina Example',
			'Acme Holding',
			'call me on +49 170'
		];
		const caught = new DrizzleQueryError(
			'insert into "access_request" ("status", "justification", "submitted_email", "submitted_name", "submitted_company") values ($1, $2, $3, $4, $5)',
			['unverified', personal[3], personal[0], personal[1], personal[2]],
			Object.assign(new Error('invalid byte sequence for encoding "UTF8": 0x00'), {
				code: '22021'
			})
		);

		await handleError({
			kind: 'unknown',
			error: caught,
			event: fakeEvent('/en/request', '', '/(portal)/request')
		});

		const log = [...errors.mock.calls, ...infos.mock.calls].flat().map(String).join('\n');
		expect(log).toContain('/(portal)/request');
		for (const value of personal) expect.soft(log, 'error log line').not.toContain(value);
		expect.soft(log, 'error log line').not.toContain('params:');
	});
});
