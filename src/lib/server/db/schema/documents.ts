import { sql } from 'drizzle-orm';
import {
	boolean,
	check,
	index,
	integer,
	pgTable,
	primaryKey,
	text,
	timestamp,
	uniqueIndex,
	uuid
} from 'drizzle-orm/pg-core';
import type { DocumentStatus, DocumentTier } from '../../../content-types';
import { servicePrincipal } from './service-principals';
import { staffUser } from './staff';

// Re-exported so schema consumers need only one import; the values themselves
// live in src/lib/content-types.ts because components need them too.
export type { DocumentStatus, DocumentTier };

export const documentCategory = pgTable('document_category', {
	id: uuid('id').primaryKey().defaultRandom(),
	slug: text('slug').notNull().unique(),
	position: integer('position').notNull().default(0),
	createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
	updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
});

export const documentCategoryTranslation = pgTable(
	'document_category_translation',
	{
		categoryId: uuid('category_id')
			.notNull()
			.references(() => documentCategory.id, { onDelete: 'cascade' }),
		locale: text('locale').notNull(),
		name: text('name').notNull()
	},
	(table) => [primaryKey({ columns: [table.categoryId, table.locale] })]
);

export const document = pgTable(
	'document',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		slug: text('slug').notNull().unique(),
		categoryId: uuid('category_id')
			.notNull()
			.references(() => documentCategory.id, { onDelete: 'cascade' }),
		// The gate is Phase 2; the column is here from the start so the portal
		// filters on it from the first query and the security test guarding that
		// filter is permanent rather than retrofitted.
		tier: text('tier').notNull().default('public'),
		status: text('status').notNull().default('draft'),
		position: integer('position').notNull().default(0),
		// The document's place on the portal's home page, or null when it is not
		// pinned (spec "Documents: an explicit pin"). One nullable column rather
		// than a flag and an order, so "pinned without a place" and "a place but
		// not pinned" cannot be written. Every pin counts against the home page's
		// five, whatever the status; only `documents.pin` writes it.
		pinPosition: integer('pin_position'),
		// The last change to which documents the home page shows or their order
		// (`documents.pin`), on each document that change pinned, unpinned or
		// moved. The portal's "last updated" reads it; no version moves.
		homeChangedAt: timestamp('home_changed_at', { withTimezone: true }),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [
		index('document_category_idx').on(table.categoryId),
		check('document_tier_check', sql`${table.tier} IN ('public', 'request', 'nda')`),
		check('document_status_check', sql`${table.status} IN ('draft', 'published', 'archived')`),
		check('document_pin_position_check', sql`${table.pinPosition} >= 0`)
	]
);

export const documentTranslation = pgTable(
	'document_translation',
	{
		documentId: uuid('document_id')
			.notNull()
			.references(() => document.id, { onDelete: 'cascade' }),
		locale: text('locale').notNull(),
		title: text('title').notNull(),
		summary: text('summary')
	},
	(table) => [primaryKey({ columns: [table.documentId, table.locale] })]
);

export const documentFile = pgTable(
	'document_file',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		documentId: uuid('document_id')
			.notNull()
			.references(() => document.id, { onDelete: 'cascade' }),
		locale: text('locale').notNull(),
		version: integer('version').notNull(),
		storageKey: text('storage_key').notNull(),
		sha256: text('sha256').notNull(),
		sizeBytes: integer('size_bytes').notNull(),
		filename: text('filename').notNull(),
		contentType: text('content_type').notNull(),
		// Nullable, and staying that way: the count is a by-product of the
		// upload guard (`readPdfPageCount`), so a row written before this column
		// existed has none, and back-filling would mean re-reading every stored
		// PDF. A non-PDF file has no count to record either. Readers must treat
		// null as "unknown", never as zero.
		pageCount: integer('page_count'),
		validFrom: timestamp('valid_from', { withTimezone: true }),
		validUntil: timestamp('valid_until', { withTimezone: true }),
		isCurrent: boolean('is_current').notNull().default(false),
		uploadedByStaffId: uuid('uploaded_by_staff_id').references(() => staffUser.id, {
			onDelete: 'set null'
		}),
		// No `ON DELETE`: a principal is never deleted, so its uploads keep naming it.
		uploadedByServicePrincipalId: uuid('uploaded_by_service_principal_id').references(
			() => servicePrincipal.id
		),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [
		check(
			'document_file_uploader_check',
			sql`num_nonnulls(${table.uploadedByStaffId}, ${table.uploadedByServicePrincipalId}) <= 1`
		),
		uniqueIndex('document_file_version_idx').on(table.documentId, table.locale, table.version),
		// Exactly one current file per (document, locale), enforced by the
		// database rather than by the code that swaps them.
		uniqueIndex('document_file_current_idx')
			.on(table.documentId, table.locale)
			.where(sql`${table.isCurrent}`)
	]
);
