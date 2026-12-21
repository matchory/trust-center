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
import { document } from './documents';

export const postureStatement = pgTable(
	'posture_statement',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		slug: text('slug').notNull().unique(),
		status: text('status').notNull().default('none'),
		linkKind: text('link_kind').notNull().default('none'),
		// `set null` for the reason `certification.certificate_document_id` gives:
		// deleting the document must not delete the operator's statement. The
		// kind stays `document` with no target, which the public list reads as
		// "no link" rather than a broken one.
		linkDocumentId: uuid('link_document_id').references(() => document.id, {
			onDelete: 'set null'
		}),
		linkSection: text('link_section'),
		linkUrl: text('link_url'),
		published: boolean('published').notNull().default(false),
		position: integer('position').notNull().default(0),
		// When the home page's list this statement is on last changed: what it
		// shows or in which order. Not the version (`updated_at`), which a move
		// must not touch or every open editor's save would turn stale; read only
		// by the portal's "last updated" date, so a rearranged home page dates
		// itself. Null until the first change after drizzle/0057.
		homeChangedAt: timestamp('home_changed_at', { withTimezone: true }),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [
		check(
			'posture_statement_status_check',
			sql`${table.status} IN ('none', 'current', 'on_request')`
		),
		check(
			'posture_statement_link_kind_check',
			sql`${table.linkKind} IN ('none', 'document', 'section', 'url')`
		),
		check(
			'posture_statement_link_section_check',
			sql`${table.linkSection} IS NULL OR ${table.linkSection} IN ('documents', 'controls', 'subprocessors', 'faq', 'updates')`
		),
		// Only the column matching the kind may hold a value. A `document` link
		// whose document was deleted is the one legitimate null (`set null`), so
		// that column is not required, only the other two are forbidden.
		check(
			'posture_statement_link_consistency_check',
			sql`(${table.linkSection} IS NULL OR ${table.linkKind} = 'section')
				AND (${table.linkUrl} IS NULL OR ${table.linkKind} = 'url')
				AND (${table.linkDocumentId} IS NULL OR ${table.linkKind} = 'document')
				AND (${table.linkKind} <> 'section' OR ${table.linkSection} IS NOT NULL)
				AND (${table.linkKind} <> 'url' OR ${table.linkUrl} IS NOT NULL)`
		),
		check(
			'posture_statement_link_url_check',
			sql`${table.linkUrl} IS NULL OR ${table.linkUrl} LIKE 'https://%'`
		)
	]
);

export const postureStatementTranslation = pgTable(
	'posture_statement_translation',
	{
		statementId: uuid('statement_id')
			.notNull()
			.references(() => postureStatement.id, { onDelete: 'cascade' }),
		locale: text('locale').notNull(),
		label: text('label').notNull(),
		statement: text('statement').notNull()
	},
	(table) => [primaryKey({ columns: [table.statementId, table.locale] })]
);
