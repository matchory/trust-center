import { sql } from 'drizzle-orm';
import {
	bigint,
	check,
	date,
	integer,
	pgTable,
	primaryKey,
	text,
	timestamp,
	uuid
} from 'drizzle-orm/pg-core';
import { staffUser } from './staff';
import type { ApiCapability } from '../../../api-types';

/**
 * An inbound API credential. `revoked_at` rather than a delete: audit rows carry
 * `api_token.id` as an actor for the life of the log, and the log forbids DELETE
 * precisely so history stays resolvable (spec §3.3).
 */
export const apiToken = pgTable(
	'api_token',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		name: text('name').notNull(),
		// The public segment of the token. Unique and indexed because it is what
		// verification looks up — without it, resolving a presented token means
		// hashing every row.
		lookup: text('lookup').notNull().unique(),
		// SHA-256 of the whole presented token, hex. The token itself is shown
		// once at creation and is not recoverable (spec §3.2).
		tokenHash: text('token_hash').notNull(),
		capabilities: text('capabilities').array().$type<ApiCapability[]>().notNull(),
		createdBy: uuid('created_by')
			.notNull()
			.references(() => staffUser.id),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		expiresAt: timestamp('expires_at', { withTimezone: true }),
		revokedAt: timestamp('revoked_at', { withTimezone: true }),
		// Coarsened to five minutes by the writer (spec §3.5): an uncoarsened
		// value makes every call an update to one hot row, so a polling consumer
		// serialises against itself.
		lastUsedAt: timestamp('last_used_at', { withTimezone: true })
	},
	(table) => [
		// Kept in sync with API_CAPABILITIES by hand — Drizzle cannot express a
		// check over an array's elements, and a token carrying an unknown
		// capability would be a credential nobody can reason about. `scim:write`
		// stays for rows minted with it: no code grants anything for it.
		check(
			'api_token_capabilities_check',
			sql`${table.capabilities} <@ ARRAY['activity:read', 'facts:write', 'scim:write']::text[]`
		),
		// Not array_length(...) >= 1: array_length of '{}' is NULL, and NULL >= 1
		// is NULL, which a CHECK treats as satisfied — the empty array would
		// silently pass. cardinality() returns 0 for '{}', so this actually rejects it.
		check('api_token_capabilities_nonempty', sql`cardinality(${table.capabilities}) >= 1`)
	]
);

/**
 * Per-token, per-day evidence that a read happened and which rows it covered.
 *
 * Deliberately NOT the audit log (spec §8.2): `audit_event` forbids DELETE and
 * `retention.ts` does not sweep it, so a consumer polling every minute would
 * write permanent rows forever. This table is ordinary — deletable, sweepable —
 * because it is operational evidence about an integration, not a record of a
 * decision about a person.
 */
export const apiTokenRead = pgTable(
	'api_token_read',
	{
		tokenId: uuid('token_id')
			.notNull()
			.references(() => apiToken.id),
		day: date('day').notNull(),
		count: integer('count').notNull().default(0),
		// The seq span the token saw that day. Null when every call that day
		// returned an empty page.
		firstSeq: bigint('first_seq', { mode: 'bigint' }),
		lastSeq: bigint('last_seq', { mode: 'bigint' })
	},
	(table) => [primaryKey({ columns: [table.tokenId, table.day] })]
);
