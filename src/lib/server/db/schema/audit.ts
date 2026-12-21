import { sql } from 'drizzle-orm';
import {
	bigint,
	bigserial,
	boolean,
	check,
	index,
	jsonb,
	pgTable,
	primaryKey,
	text,
	timestamp,
	uuid
} from 'drizzle-orm/pg-core';
import type { AuditActor } from '../../audit';

export const auditEvent = pgTable(
	'audit_event',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		// Monotonic insertion order. `gen_random_uuid()` (the `id` column's
		// default) has no ordering relationship to insertion time, so same-
		// timestamp events order nondeterministically without this — and,
		// unlike a random id, a gap in `seq` makes a deleted row detectable.
		seq: bigserial('seq', { mode: 'bigint' }).notNull().unique(),
		at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
		actorType: text('actor_type').$type<AuditActor['type']>().notNull(),
		actorId: text('actor_id'),
		action: text('action').notNull(),
		subjectType: text('subject_type'),
		subjectId: text('subject_id'),
		ip: text('ip'),
		ua: text('ua'),
		requestId: text('request_id'),
		meta: jsonb('meta'),
		// Who acted through which agent (operations spec §Audit attribution):
		// the person stays the actor, these name the grant and the client's host.
		// No foreign key, so OAuth rows can be cleaned up without touching the
		// log; immutable under the append-only trigger, like `action`.
		actorGrantId: uuid('actor_grant_id'),
		actorClientHost: text('actor_client_host'),
		// The credential a service principal authenticated with; its sibling is
		// `actor_grant_id`, and like it carries no foreign key. Held equal by the
		// append-only trigger (drizzle/0051).
		actorCredentialId: uuid('actor_credential_id')
	},
	(table) => [
		index('audit_event_subject_idx').on(table.subjectType, table.subjectId),
		index('audit_event_at_idx').on(table.at),
		index('audit_event_actor_idx').on(table.actorType, table.actorId),
		// The Overview's "last published" (spec §8.3) asks for the newest event
		// whose action ends in `.published`. A leading `%` is unindexable, even
		// by `audit_event_action_idx`, so without this the planner walks
		// `audit_event_seq_unique` backwards until it meets a publish row — the
		// cost being every event written *since* the last publish, and a scan of
		// the whole ledger on a deployment that has never published one.
		//
		// `audit_event` is append-only and never pruned, so that degrades
		// permanently: the same class of unbounded scan the audit-sink spec's
		// B1 §4.1 rewrote `unshippedTail` to retire.
		//
		// Partial, and the predicate is written exactly as the query writes it —
		// Postgres matches a partial index by comparing predicates, so the two
		// must stay identical or the index is silently unused. `seq DESC` so the
		// LIMIT 1 is the index's first row.
		//
		// **`.nullsFirst()` is load-bearing** (`INDEX-NULLS-ORDERING`, drizzle/0034).
		// Drizzle's bare `.desc()` emits `DESC NULLS LAST`; `lastPublishedAt`'s
		// `ORDER BY seq DESC` means `DESC NULLS FIRST`, and Postgres treats those
		// as different orderings even on a NOT NULL column. Declared the first
		// way, this index was used for its predicate and the plan sorted anyway —
		// no error, no slower measurement, the benefit simply gone with the
		// index's name still in the plan. `tests/integration/publish-plan.test.ts`
		// asserts the absence of the `Sort` node, because asserting the name
		// passes on an index that has stopped helping.
		// The log filtered by one action, newest first, in pages: without it a
		// rare action meant walking `audit_event_seq_unique` back through the whole
		// ledger to fill a page. Ascending on purpose: read backwards it is
		// `seq DESC NULLS FIRST`, which is what the page's bare `ORDER BY seq DESC`
		// means, and read forwards it serves paging towards newer events.
		// `tests/integration/audit-plan.test.ts` asserts the plan has no `Sort`.
		index('audit_event_action_idx').on(table.action, table.seq),
		index('audit_event_published_idx')
			.on(table.seq.desc().nullsFirst())
			.where(sql`${table.action} LIKE '%.published'`),
		// Widened by hand in drizzle/0025 for the 'subscriber' actor (spec §10.1),
		// in drizzle/0029 for 'api-token' (spec §8.1), in drizzle/0051 for
		// 'service' and in drizzle/0053 for 'scim': Drizzle regenerates check constraints rather than altering
		// them, so this text is kept in sync with those migrations' hand-written
		// ALTERs by hand too. The
		// `AuditActor` union is the other half — `tests/integration/audit.test.ts`
		// asserts every one of its members inserts, so the two cannot drift.
		check(
			'audit_event_actor_type_check',
			sql`${table.actorType} IN ('staff', 'staff-unresolved', 'requester', 'subscriber', 'system', 'api-token', 'service', 'scim')`
		)
	]
);

/**
 * The id of the transaction that inserted each audit event, which is what
 * `xmin` is, kept where it can be indexed: `/api/v2/activity` pages on
 * `(xid, seq)` for the reason it once paged on `(xmin, seq)` — `seq` is
 * assigned at INSERT and a row becomes visible at COMMIT, so a consumer paging
 * on `seq` alone skips a row that commits late (backlog `ACTIVITY-SCAN`).
 *
 * **A table of its own, not a column on `audit_event`,** because filling a
 * column for the rows already written is an UPDATE, and an UPDATE gives every
 * row a new `xmin`: the audit sink and egress fan-out, which still key on
 * `xmin`, would ship and deliver the whole history again.
 *
 * Written only by a trigger on `audit_event` (drizzle/0043), with the inserting
 * transaction's own id; a direct INSERT, UPDATE, DELETE or TRUNCATE is refused.
 * Rows from before that migration carry the `xmin` they had then, so a cursor
 * issued before it still names the same position.
 */
export const auditEventXid = pgTable(
	'audit_event_xid',
	{
		xid: bigint('xid', { mode: 'bigint' }).notNull(),
		seq: bigint('seq', { mode: 'bigint' })
			.notNull()
			.references(() => auditEvent.seq)
	},
	(table) => [primaryKey({ columns: [table.xid, table.seq] })]
);

/**
 * Which numbering `audit_event_xid` holds. An `/api/v2/activity` cursor names a
 * position in one numbering, and the rebuild after a restore or a move
 * (tools/rebuild-activity-ids.js) replaces every id: a cursor kept across it
 * would pass over events or read them twice with nothing saying so. The
 * rebuild writes a new value here in the same transaction, every cursor carries
 * the value it was issued under, and one that carries another is refused.
 *
 * No row until the first rebuild, which reads as generation zero: the value a
 * cursor without a generation is taken to carry, so those stay good exactly as
 * long as the ids they were issued on do.
 *
 * A random number rather than a count. A count restored from a backup taken
 * before a rebuild would be given out a second time by the next one, and a
 * cursor from the lost numbering would pass as current.
 */
export const auditEventXidGeneration = pgTable(
	'audit_event_xid_generation',
	{
		id: boolean('id').primaryKey().default(true),
		generation: bigint('generation', { mode: 'bigint' }).notNull()
	},
	(table) => [check('audit_event_xid_generation_one_row', sql`${table.id}`)]
);
