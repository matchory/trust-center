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
		// Insertion order, and a gap reveals a deleted row.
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
		// No foreign key, so OAuth rows can be cleaned up without touching the log.
		actorGrantId: uuid('actor_grant_id'),
		actorClientHost: text('actor_client_host'),
		actorCredentialId: uuid('actor_credential_id')
	},
	(table) => [
		index('audit_event_subject_idx').on(table.subjectType, table.subjectId),
		index('audit_event_at_idx').on(table.at),
		index('audit_event_actor_idx').on(table.actorType, table.actorId),
		// Ascending: read backwards it is the DESC NULLS FIRST a bare `ORDER BY seq DESC` means.
		index('audit_event_action_idx').on(table.action, table.seq),
		index('audit_event_action_at_idx').on(table.action, table.at),
		// Must match the query's predicate and its bare DESC exactly, or Postgres silently sorts.
		index('audit_event_published_idx')
			.on(table.seq.desc().nullsFirst())
			.where(sql`${table.action} LIKE '%.published'`),
		// Kept in sync by hand with the migrations' ALTERs and the `AuditActor` union.
		check(
			'audit_event_actor_type_check',
			sql`${table.actorType} IN ('staff', 'staff-unresolved', 'requester', 'subscriber', 'system', 'service', 'scim')`
		)
	]
);

/** The order every reader follows. An `erasure` entry places a cleared event a second time. */
export const auditEventXid = pgTable(
	'audit_event_xid',
	{
		xid: bigint('xid', { mode: 'bigint' }).notNull(),
		seq: bigint('seq', { mode: 'bigint' })
			.notNull()
			.references(() => auditEvent.seq),
		erasure: boolean('erasure').notNull().default(false)
	},
	(table) => [primaryKey({ columns: [table.xid, table.seq] })]
);

/** No row means zero for both. The generation is random: a restored count would repeat. */
export const auditEventXidGeneration = pgTable(
	'audit_event_xid_generation',
	{
		id: boolean('id').primaryKey().default(true),
		generation: bigint('generation', { mode: 'bigint' }).notNull(),
		/** Added to this server's transaction ids, so that they follow the ids of an earlier one. */
		xidOffset: bigint('xid_offset', { mode: 'bigint' })
			.notNull()
			.default(sql`0`)
	},
	(table) => [check('audit_event_xid_generation_one_row', sql`${table.id}`)]
);
