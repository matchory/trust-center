import { index, integer, pgTable, text, timestamp } from 'drizzle-orm/pg-core';

/** Keys are hashed by the caller: a raw address here would escape erasure. */
export const rateLimit = pgTable(
	'rate_limit',
	{
		key: text('key').primaryKey(),
		windowStart: timestamp('window_start', { withTimezone: true }).notNull(),
		count: integer('count').notNull().default(0)
	},
	(table) => [index('rate_limit_window_idx').on(table.windowStart)]
);
