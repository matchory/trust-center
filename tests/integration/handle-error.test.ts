import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { handleError } from '../../src/hooks.server';
import { createDb, type Db } from '../../src/lib/server/db';
import { accessRequest } from '../../src/lib/server/db/schema';
import { fakeEvent } from '../helpers/hooks';

/** Postgres refuses a real insert, so the logged error carries the driver's cause and code. */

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
