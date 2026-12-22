import { sql } from 'drizzle-orm';
import { check, pgTable, primaryKey, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { servicePrincipal } from './service-principals';

/** Created by staff only: a client naming new labels would defeat its label scope. */
export const label = pgTable('label', {
	id: uuid('id').primaryKey().defaultRandom(),
	key: text('key').notNull().unique(),
	name: text('name').notNull(),
	description: text('description'),
	createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
});

export const domainLabel = pgTable(
	'domain_label',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		pattern: text('pattern').notNull(),
		labelId: uuid('label_id')
			.notNull()
			// Cascade, unlike a rule's label: a fact can be asserted again.
			.references(() => label.id, { onDelete: 'cascade' }),
		assertedBy: uuid('asserted_by')
			.notNull()
			.references(() => servicePrincipal.id),
		assertedAt: timestamp('asserted_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [
		unique('domain_label_pattern_label_unique').on(table.pattern, table.labelId),
		// Lookups compare against lowercase candidates, so another spelling would silently never match.
		check('domain_label_pattern_normal', sql`${table.pattern} = lower(btrim(${table.pattern}))`)
	]
);

/** Also bounds what a sync may retract, so a client cannot remove labels it is not trusted with. */
export const servicePrincipalLabel = pgTable(
	'service_principal_label',
	{
		principalId: uuid('principal_id')
			.notNull()
			.references(() => servicePrincipal.id),
		labelId: uuid('label_id')
			.notNull()
			.references(() => label.id, { onDelete: 'cascade' })
	},
	(table) => [primaryKey({ columns: [table.principalId, table.labelId] })]
);
