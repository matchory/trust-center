import { boolean, integer, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { document } from './documents';
import { staffUser } from './staff';

export const certification = pgTable('certification', {
	id: uuid('id').primaryKey().defaultRandom(),
	slug: text('slug').notNull().unique(),
	framework: text('framework').notNull(),
	issuer: text('issuer'),
	validFrom: timestamp('valid_from', { withTimezone: true }),
	validUntil: timestamp('valid_until', { withTimezone: true }),
	certificateDocumentId: uuid('certificate_document_id').references(() => document.id, {
		onDelete: 'set null'
	}),
	ownerStaffId: uuid('owner_staff_id').references(() => staffUser.id, { onDelete: 'set null' }),
	published: boolean('published').notNull().default(false),
	position: integer('position').notNull().default(0),
	// What visitors are told. `updated_at` also moves with the owner, whom they do not see.
	contentChangedAt: timestamp('content_changed_at', { withTimezone: true }).notNull().defaultNow(),
	createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
	updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
});

export const certificationTranslation = pgTable(
	'certification_translation',
	{
		certificationId: uuid('certification_id')
			.notNull()
			.references(() => certification.id, { onDelete: 'cascade' }),
		locale: text('locale').notNull(),
		scope: text('scope').notNull()
	},
	(table) => [primaryKey({ columns: [table.certificationId, table.locale] })]
);
