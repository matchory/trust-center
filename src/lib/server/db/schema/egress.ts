import { sql } from 'drizzle-orm';
import {
	bigint,
	boolean,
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
import { accessRequest } from './access';
import { requester } from './requesters';

export const CHANNEL_KINDS = ['slack', 'teams'] as const;
export type ChannelKind = (typeof CHANNEL_KINDS)[number];
export type EndpointKind = 'webhook' | ChannelKind;

/** A closed set, never the response body: an echoed name or address would escape erasure. */
export const DELIVERY_ERROR_REASONS = [
	'http_status',
	'redirect_refused',
	'destination_denied',
	'timeout',
	'network',
	'signing_key_missing',
	// `validateEndpointUrl` refused the stored URL; `destination_denied` is about where it resolves.
	'url',
	'egress_disabled',
	'credentials_missing',
	'credentials_refused',
	'channel_unreachable',
	'message_refused',
	'service_error'
] as const;
export type DeliveryErrorReason = (typeof DELIVERY_ERROR_REASONS)[number];

export const eventEndpoint = pgTable(
	'event_endpoint',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		// Never a telemetry attribute: it is free text and may hold an address.
		name: text('name').notNull(),
		kind: text('kind').$type<EndpointKind>().notNull(),
		url: text('url'),
		/** Slack's or Teams' own id of the channel. */
		channelId: text('channel_id'),
		/** Whether people decide requests from this channel's messages. */
		decisions: boolean('decisions').notNull().default(false),
		secretVersion: integer('secret_version').notNull().default(1),
		enabled: boolean('enabled').notNull().default(true),
		/** With `cursorSeq` a position in `audit_event_xid`. */
		cursorXid: bigint('cursor_xid', { mode: 'bigint' }).notNull(),
		// Not `.default(0n)`: drizzle-kit cannot serialise a BigInt, and `db:generate` crashes.
		cursorSeq: bigint('cursor_seq', { mode: 'bigint' })
			.notNull()
			.default(sql`0`),
		/** Where the current run of failures began; a success or a quiet spell ends it. */
		failingSince: timestamp('failing_since', { withTimezone: true }),
		lastFailureAt: timestamp('last_failure_at', { withTimezone: true }),
		disabledAt: timestamp('disabled_at', { withTimezone: true }),
		disabledReason: text('disabled_reason'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [
		check('event_endpoint_kind_check', sql`${table.kind} IN ('webhook', 'slack', 'teams')`),
		check(
			'event_endpoint_address_check',
			sql`(${table.kind} = 'webhook') = (${table.url} IS NOT NULL)
			AND (${table.kind} = 'webhook') = (${table.channelId} IS NULL)`
		),
		check(
			'event_endpoint_decisions_check',
			sql`${table.kind} <> 'webhook' OR ${table.decisions} = false`
		),
		check(
			'event_endpoint_disabled_check',
			sql`(${table.enabled} = false) = (${table.disabledAt} IS NOT NULL)`
		)
	]
);

export const eventEndpointFilter = pgTable(
	'event_endpoint_filter',
	{
		endpointId: uuid('endpoint_id')
			.notNull()
			.references(() => eventEndpoint.id, { onDelete: 'cascade' }),
		pattern: text('pattern').notNull()
	},
	(table) => [primaryKey({ columns: [table.endpointId, table.pattern] })]
);

/** References the event and never holds a rendered body, which an erasure would not reach. */
export const eventDelivery = pgTable(
	'event_delivery',
	{
		// The consumer's idempotency key: a retry renders again, so its body can differ.
		id: uuid('id').primaryKey().defaultRandom(),
		endpointId: uuid('endpoint_id')
			.notNull()
			.references(() => eventEndpoint.id, { onDelete: 'cascade' }),
		auditSeq: bigint('audit_seq', { mode: 'bigint' }).notNull(),
		auditId: uuid('audit_id').notNull(),
		status: text('status').notNull().default('pending'),
		attempts: integer('attempts').notNull().default(0),
		nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
		lastStatusCode: integer('last_status_code'),
		lastError: text('last_error'),
		deliveredAt: timestamp('delivered_at', { withTimezone: true }),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [
		// Makes a replayed fan-out a no-op.
		unique('event_delivery_endpoint_seq_key').on(table.endpointId, table.auditSeq),
		index('event_delivery_claim_idx')
			.on(table.nextAttemptAt)
			.where(sql`${table.status} = 'pending'`),
		index('event_delivery_endpoint_idx')
			.on(table.endpointId, table.status)
			.where(sql`${table.status} = 'pending'`),
		// `nullsFirst()` matches the reads' bare DESC; without it Postgres sorts anyway.
		index('event_delivery_outcome_idx').on(
			table.endpointId,
			table.createdAt.desc().nullsFirst(),
			table.id.desc().nullsFirst()
		),
		check(
			'event_delivery_status_check',
			sql`${table.status} IN ('pending', 'delivered', 'failed', 'skipped')`
		)
	]
);

/** Where a message that names a person was posted, so that it can be changed or blanked. */
export const channelMessage = pgTable(
	'channel_message',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		// Address and kind are copied: a message outlives its channel's entry in the console.
		endpointId: uuid('endpoint_id').references(() => eventEndpoint.id, { onDelete: 'set null' }),
		kind: text('kind').$type<ChannelKind>().notNull(),
		channelId: text('channel_id').notNull(),
		/** Slack's `ts` or Teams' activity id. */
		messageId: text('message_id').notNull(),
		/** Teams only: the conversation a message started. */
		conversationId: text('conversation_id'),
		auditSeq: bigint('audit_seq', { mode: 'bigint' }).notNull(),
		requesterId: uuid('requester_id')
			.notNull()
			.references(() => requester.id, { onDelete: 'cascade' }),
		/** Set while the message shows a request as waiting for a decision. */
		openRequestId: uuid('open_request_id').references(() => accessRequest.id, {
			onDelete: 'set null'
		}),
		attempts: integer('attempts').notNull().default(0),
		nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [
		unique('channel_message_place_key').on(table.kind, table.channelId, table.messageId),
		index('channel_message_requester_idx').on(table.requesterId),
		index('channel_message_open_idx')
			.on(table.openRequestId)
			.where(sql`${table.openRequestId} IS NOT NULL`),
		check('channel_message_kind_check', sql`${table.kind} IN ('slack', 'teams')`),
		check(
			'channel_message_conversation_check',
			sql`(${table.kind} = 'teams') = (${table.conversationId} IS NOT NULL)`
		)
	]
);
