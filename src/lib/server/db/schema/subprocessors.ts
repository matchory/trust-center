import { sql } from 'drizzle-orm';
import {
	boolean,
	check,
	integer,
	pgTable,
	primaryKey,
	text,
	timestamp,
	uuid
} from 'drizzle-orm/pg-core';
import { reviewColumns } from './review';

export const subprocessor = pgTable(
	'subprocessor',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		slug: text('slug').notNull().unique(),
		name: text('name').notNull(),
		legalEntity: text('legal_entity').notNull(),
		country: text('country').notNull(),
		region: text('region').notNull(),
		hostingProvider: text('hosting_provider'),
		dpaUrl: text('dpa_url'),
		startedAt: timestamp('started_at', { withTimezone: true }),
		/** Set rather than deleted: a removed subprocessor still has to be disclosed. */
		endedAt: timestamp('ended_at', { withTimezone: true }),
		published: boolean('published').notNull().default(false),
		position: integer('position').notNull().default(0),
		/** A hostname, never a URL. */
		domain: text('domain'),
		logoStorageKey: text('logo_storage_key'),
		logoContentType: text('logo_content_type'),
		logoSha256: text('logo_sha256'),
		logoSource: text('logo_source'),
		...reviewColumns(),
		// What visitors are told. `updated_at` also moves with the owner and reviews, which they do not see.
		contentChangedAt: timestamp('content_changed_at', { withTimezone: true })
			.notNull()
			.defaultNow(),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [
		check('subprocessor_logo_source_check', sql`${table.logoSource} IN ('uploaded', 'fetched')`),
		check(
			'subprocessor_logo_complete_check',
			sql`(${table.logoStorageKey} IS NULL) = (${table.logoContentType} IS NULL)
			AND (${table.logoStorageKey} IS NULL) = (${table.logoSha256} IS NULL)
			AND (${table.logoStorageKey} IS NULL) = (${table.logoSource} IS NULL)`
		)
	]
);

export const subprocessorTranslation = pgTable(
	'subprocessor_translation',
	{
		subprocessorId: uuid('subprocessor_id')
			.notNull()
			.references(() => subprocessor.id, { onDelete: 'cascade' }),
		locale: text('locale').notNull(),
		purpose: text('purpose').notNull(),
		dataCategories: text('data_categories').notNull()
	},
	(table) => [primaryKey({ columns: [table.subprocessorId, table.locale] })]
);
