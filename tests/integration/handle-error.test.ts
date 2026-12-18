import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { handleError } from '../../src/hooks.server';
import { createDb, type Db } from '../../src/lib/server/db';
import { accessRequest } from '../../src/lib/server/db/schema';
import { fakeEvent } from '../helpers/hooks';

/**
 * The unit test holds `handleError` to a hand-built `DrizzleQueryError`; this
 * one lets Postgres refuse a real insert, so the error the hook logs is the one
 * a NUL in the request form actually raises, cause and code included.
 */

let db: Db;
let close: () => Promise<void>;

beforeAll(() => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
});

afterEach(() => vi.restoreAllMocks());
afterAll(() => close());

it('logs a query Postgres refused by its statement and code, without the values bound to it', async () => {
	const email = 'someone-else@acme.example';
	const caught = await db
		.insert(accessRequest)
		.values({
			status: 'unverified',
			submittedEmail: email,
			submittedName: 'Nina\u0000Example',
			submittedCompany: 'Acme Holding'
		})
		.then(
			() => null,
			(error: unknown) => error
		);
	expect(caught).toBeInstanceOf(Error);

	const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
	await handleError({
		kind: 'unknown',
		error: caught,
		event: fakeEvent('/en/request', '', '/(portal)/request')
	});

	expect(errors).toHaveBeenCalledOnce();
	const line = String(errors.mock.calls[0]![0]);
	expect(JSON.parse(line)).toMatchObject({
		name: 'DrizzleQueryError',
		code: '22021',
		query: expect.stringContaining('insert into "access_request"')
	});
	for (const value of [email, 'Nina', 'Acme Holding', 'params:']) expect(line).not.toContain(value);
});
