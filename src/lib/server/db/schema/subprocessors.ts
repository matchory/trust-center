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

export const subprocessor = pgTable(
	'subprocessor',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		slug: text('slug').notNull().unique(),
		name: text('name').notNull(),
		legalEntity: text('legal_entity').notNull(),
		/** ISO 3166-1 alpha-2, rendered through Intl.DisplayNames per locale. */
		country: text('country').notNull(),
		region: text('region').notNull(),
		hostingProvider: text('hosting_provider'),
		dpaUrl: text('dpa_url'),
		startedAt: timestamp('started_at', { withTimezone: true }),
		/** Set rather than deleted: a removed subprocessor is a disclosure, not an
		 * absence, and DACH data processing agreements frequently require notice. */
		endedAt: timestamp('ended_at', { withTimezone: true }),
		published: boolean('published').notNull().default(false),
		position: integer('position').notNull().default(0),
		/** The vendor's website, a hostname: where its logo is looked for, never a URL. */
		domain: text('domain'),
		/**
		 * The stored logo: its object, the type sniffed from its bytes (served
		 * verbatim under `nosniff`), the digest its address is versioned by, and
		 * whether a person uploaded it or it was fetched from `domain`.
		 */
		logoStorageKey: text('logo_storage_key'),
		logoContentType: text('logo_content_type'),
		logoSha256: text('logo_sha256'),
		logoSource: text('logo_source'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [
		check('subprocessor_logo_source_check', sql`${table.logoSource} IN ('uploaded', 'fetched')`),
		// A logo is all four columns or none: a key without its type would have
		// to be guessed at, which is how stored bytes become a script.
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
