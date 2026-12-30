import { getTableName, is } from 'drizzle-orm';
import { getTableConfig, PgTable } from 'drizzle-orm/pg-core';
import { expect, it } from 'vitest';
import * as schema from '../../src/lib/server/db/schema';

/** What an erasure does about each, and about an event whose subject is a row of it. */
const ERASURE: Record<string, string> = {
	access_grant: 'kept: names nobody once the requester is blanked',
	access_request: 'kept: names nobody once its texts are blanked',
	channel_message: 'kept until the message is blanked, then deleted; no event names one',
	magic_link: 'deleted, and no event names one',
	nda_acceptance: 'kept with the name; the trigger lets the purge clear its id from the log',
	requester_session: 'deleted, and no event names one'
};

it('every table with rows about a requester has its place in the erasure', () => {
	const tables = Object.values(schema).filter((value) => is(value, PgTable));
	const aboutThem = tables.filter((table) =>
		getTableConfig(table).foreignKeys.some(
			(key) => key.reference().foreignTable === schema.requester
		)
	);

	expect(aboutThem.map(getTableName).sort()).toEqual(Object.keys(ERASURE).sort());
});
