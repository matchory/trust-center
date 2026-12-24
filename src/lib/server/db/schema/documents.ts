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
		tier: text('tier').notNull().default('public'),
		status: text('status').notNull().default('draft'),
		ownerStaffId: uuid('owner_staff_id').references(() => staffUser.id, { onDelete: 'set null' }),
		position: integer('position').notNull().default(0),
		// Null when not pinned. Every pin counts against the home page's limit, whatever the status.
		pinPosition: integer('pin_position'),
		// Not `updated_at`: moving that would turn every open editor's save stale.
		homeChangedAt: timestamp('home_changed_at', { withTimezone: true }),
		// What visitors are told. `updated_at` also moves with the groups, which they do not see.
		contentChangedAt: timestamp('content_changed_at', { withTimezone: true })
			.notNull()
			.defaultNow(),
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
		thumbnailKey: text('thumbnail_key'),
		sha256: text('sha256').notNull(),
		sizeBytes: integer('size_bytes').notNull(),
		filename: text('filename').notNull(),
		contentType: text('content_type').notNull(),
		// Null means unknown, never zero.
		pageCount: integer('page_count'),
		validFrom: timestamp('valid_from', { withTimezone: true }),
		validUntil: timestamp('valid_until', { withTimezone: true }),
		isCurrent: boolean('is_current').notNull().default(false),
		uploadedByStaffId: uuid('uploaded_by_staff_id').references(() => staffUser.id, {
			onDelete: 'set null'
		}),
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
		uniqueIndex('document_file_current_idx')
			.on(table.documentId, table.locale)
			.where(sql`${table.isCurrent}`)
	]
);
