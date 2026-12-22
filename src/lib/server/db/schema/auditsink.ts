import { sql } from 'drizzle-orm';
import {
	bigint,
	check,
	index,
	integer,
	pgTable,
	primaryKey,
	text,
	timestamp,
	unique,
	uuid
} from 'drizzle-orm/pg-core';

export const SINK_NAMES = ['s3', 'syslog'] as const;
export type SinkName = (typeof SINK_NAMES)[number];

/** A closed set, never a provider's message: that could hold personal data no erasure reaches. */
export const SHIPMENT_ERROR_REASONS = [
	'config',
	'tls',
	'timeout',
	'network',
	'auth',
	'permission',
	'not_found',
	'http_status'
] as const;
export type ShipmentErrorReason = (typeof SHIPMENT_ERROR_REASONS)[number];

/** Also the reader's cursor. No body column: it would escape erasure. */
export const auditBatch = pgTable(
	'audit_batch',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		cursorXmin: bigint('cursor_xmin', { mode: 'bigint' }).notNull(),
		cursorSeq: bigint('cursor_seq', { mode: 'bigint' }).notNull(),
		prevCursorXmin: bigint('prev_cursor_xmin', { mode: 'bigint' }).notNull(),
		prevCursorSeq: bigint('prev_cursor_seq', { mode: 'bigint' }).notNull(),
		rowCount: integer('row_count').notNull(),
		minSeq: bigint('min_seq', { mode: 'bigint' }).notNull(),
		maxSeq: bigint('max_seq', { mode: 'bigint' }).notNull(),
		byteCount: integer('byte_count').notNull(),
		digest: text('digest').notNull()
	},
	(table) => [
		unique('audit_batch_cursor_key').on(table.cursorXmin, table.cursorSeq),
		index('audit_batch_created_idx').on(table.createdAt)
	]
);

export const auditBatchShipment = pgTable(
	'audit_batch_shipment',
	{
		batchId: uuid('batch_id')
			.notNull()
			.references(() => auditBatch.id),
		sink: text('sink').notNull(),
		attempts: integer('attempts').notNull().default(0),
		nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
		lastError: text('last_error'),
		lastStatusCode: integer('last_status_code'),
		shippedAt: timestamp('shipped_at', { withTimezone: true }),
		objectKey: text('object_key'),
		digest: text('digest')
	},
	(table) => [
		primaryKey({ columns: [table.batchId, table.sink] }),
		index('audit_batch_shipment_claim_idx')
			.on(table.sink, table.nextAttemptAt)
			.where(sql`${table.shippedAt} IS NULL`),
		// Kept in sync with SINK_NAMES by hand.
		check('audit_batch_shipment_sink_check', sql`${table.sink} IN ('s3', 'syslog')`)
	]
);
