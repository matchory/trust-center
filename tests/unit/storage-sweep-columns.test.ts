import { getTableColumns, getTableName, is, type Column } from 'drizzle-orm';
import { PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import * as schema from '../../src/lib/server/db/schema';
import { STORAGE_KEY_COLUMNS, STORAGE_KEY_DOCUMENTS } from '../../src/lib/server/storage/sweep';

/**
 * The storage sweep deletes every old object no row names. A column that
 * holds storage keys and that the sweep does not read makes it delete live
 * objects, and nothing else would notice until someone asked for the file. So
 * every column that could hold one is read here from the schema, and each must
 * be one the sweep consults or one named below with the reason it holds none.
 */
const HOLDS_NO_STORAGE_KEY: Record<string, string> = {
	'setting.key': "the setting's name",
	'label.key': "the label's name, which a fact refers to",
	'rate_limit.key': 'a hashed limiter key',
	'audit_batch_shipment.object_key': "an object in the audit sink's own bucket, not this store",
	'audit_event.meta':
		'META_KEYS declares what each action may write, and none of it is a storage key',
	'oauth_client.metadata': "a client's fetched metadata document",
	'service_principal_credential.public_jwk': 'a public JWK, never a storage key',
	'pending_action.descriptions': 'what the action does, as a person reads it, by locale',
	'pending_action.input': "an operation's input, and no operation takes a storage key"
};

const name = (column: Column) => `${getTableName(column.table)}.${column.name}`;

/** Text columns named like a key or a stored object, and every jsonb column. */
function keyLikeColumns(): string[] {
	const found: string[] = [];
	for (const value of Object.values(schema)) {
		if (!is(value, PgTable)) continue;
		for (const column of Object.values(getTableColumns(value))) {
			const text = column.columnType === 'PgText' && /key$|storage|object|pdf/.test(column.name);
			if (text || column.columnType === 'PgJsonb') found.push(name(column));
		}
	}
	return found.sort();
}

describe('the storage sweep', () => {
	it('consults every column that can hold a storage key', () => {
		const consulted = new Set([...STORAGE_KEY_COLUMNS, ...STORAGE_KEY_DOCUMENTS].map(name));
		const unaccounted = keyLikeColumns().filter(
			(column) => !consulted.has(column) && !(column in HOLDS_NO_STORAGE_KEY)
		);

		expect(unaccounted).toEqual([]);
	});

	it('finds the columns it is known to need', () => {
		// The check above passes on a schema it cannot read at all; this is what
		// says it read this one.
		expect(keyLikeColumns()).toEqual(
			expect.arrayContaining([
				'document_file.storage_key',
				'nda_acceptance.record_pdf_key',
				'setting.value',
				'outbound_email.payload'
			])
		);
	});

	it('excuses no column the schema no longer has', () => {
		const present = new Set(keyLikeColumns());
		expect(Object.keys(HOLDS_NO_STORAGE_KEY).filter((column) => !present.has(column))).toEqual([]);
	});
});
